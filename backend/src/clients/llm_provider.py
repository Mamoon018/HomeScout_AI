import base64
import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, NoReturn, Protocol, Sequence

import groq
import openai

from src.core.config import Settings
from src.core.logging import DEEP_SEARCH_LOGGER_NAME
from src.exceptions.llm import LLMFailureClass, LLMProviderError, LLMResponseTruncatedError

logger = logging.getLogger(DEEP_SEARCH_LOGGER_NAME)

OPENAI_PROVIDER_NAME = "openai"
GROQ_PROVIDER_NAME = "groq"

# Both SDKs report a body cut short by the token limit with this finish reason.
_TRUNCATED_FINISH_REASON = "length"

# A clean structured completion ends with this finish reason. Any other value (for example
# "content_filter"), apart from the truncation case handled separately, means the provider
# did not produce a usable body, so the structured funnel falls back (C3.1.2 iteration M1).
_CLEAN_FINISH_REASON = "stop"

# The shared caller's funnel emits these provider-attempt and raw-body records; the sample
# runners read them back. They live here now that the funnel is shared across R1 and R2;
# `requirement_interpretation` re-exports them so existing imports keep working.
LLM_PROVIDER_ATTEMPT_EVENT = "llm_provider.attempt"
LLM_PROVIDER_RAW_BODY_EVENT = "llm_provider.raw_body"


@dataclass(frozen=True)
class LLMImage:
    """Provider-neutral image input. Encoding belongs to the provider adapter."""

    data: bytes
    mime_type: str = "image/png"

    def __post_init__(self) -> None:
        signatures = {
            "image/png": lambda value: value.startswith(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg": lambda value: value.startswith(b"\xff\xd8\xff"),
            "image/webp": lambda value: value.startswith(b"RIFF") and value[8:12] == b"WEBP",
            "image/gif": lambda value: value.startswith((b"GIF87a", b"GIF89a")),
        }
        if not isinstance(self.data, bytes) or not 0 < len(self.data) <= 8 * 1024 * 1024:
            raise ValueError("An LLM image must contain bytes, up to 8 MiB per image")
        if not isinstance(self.mime_type, str) or self.mime_type not in signatures or not signatures[self.mime_type](self.data):
            raise ValueError("Unsupported image MIME type or mismatched image signature")


def _timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def _chain_cause(classes: Sequence[LLMFailureClass]) -> LLMFailureClass:
    """Reduce the per-provider failure classes of an exhausted chain to one `cause`.

    `availability` only when EVERY provider failed that way; any `content` failure makes the chain
    `content` (one provider rejecting the request on content grounds means it is about this request,
    not an outage).
    """
    if classes and all(c == "availability" for c in classes):
        return "availability"
    return "content"


def _raise_exhausted(
    provider_error_cls: type[Exception],
    message: str,
    stage: str,
    classes: Sequence[LLMFailureClass],
) -> NoReturn:
    """Raise the injected typed error; pass `cause` only to a class that declares `carries_cause`.

    The opt-in keeps this client layer free of service-owned exception imports while letting the
    metric-resolution error require a cause. R1's error classes do not declare it and are raised
    exactly as before.
    """
    if getattr(provider_error_cls, "carries_cause", False):
        raise provider_error_cls(message, stage=stage, cause=_chain_cause(classes))
    raise provider_error_cls(message, stage=stage)


@dataclass(frozen=True)
class ToolCall:
    """One function tool call the model emitted in a turn.

    `arguments` is the raw JSON string from the model. It is not strict-validated (Groq does
    not support strict function tools), so C3.1.3 validates it in code.
    """

    id: str
    name: str
    arguments: str


@dataclass(frozen=True)
class AssistantTurn:
    """One assistant turn: its content, any tool calls, and the provider-neutral message.

    `message` is an OpenAI-chat-format assistant message the caller appends back to the
    history before the next turn. `tool_calls` is empty (never None) when the model answered
    with content only.
    """

    provider: str
    finish_reason: str | None
    content: str | None
    tool_calls: tuple[ToolCall, ...]
    message: dict


class StructuredLLMProvider(Protocol):
    """One schema-constrained generation, decoded to a dict."""

    @property
    def name(self) -> str: ...

    @property
    def model(self) -> str: ...

    @property
    def supports_images(self) -> bool: ...

    async def generate_structured(
        self,
        *,
        instruction: str,
        user_content: str,
        json_schema: dict,
        schema_name: str,
        images: Sequence[LLMImage] = (),
    ) -> dict: ...

    async def generate_turn(
        self,
        *,
        messages: list[dict],
        tools: list[dict],
        tool_choice: str | dict,
    ) -> AssistantTurn: ...

    async def aclose(self) -> None: ...


class OpenAIStructuredProvider:
    """OpenAI chat completions constrained by a strict JSON schema."""

    def __init__(self, client: openai.AsyncOpenAI, *, model: str, supports_images: bool = False) -> None:
        self._client = client
        self._model = model
        self.supports_images = supports_images

    @property
    def name(self) -> str:
        return OPENAI_PROVIDER_NAME

    @property
    def model(self) -> str:
        return self._model

    async def generate_structured(
        self,
        *,
        instruction: str,
        user_content: str,
        json_schema: dict,
        schema_name: str,
        images: Sequence[LLMImage] = (),
    ) -> dict:
        if images and not self.supports_images:
            raise LLMProviderError(f"{self.name}/{self.model} is not configured for image input")
        try:
            response = await self._client.chat.completions.create(
                model=self._model,
                messages=_build_messages(instruction, user_content, images),
                response_format=_build_response_format(json_schema, schema_name),
            )
        except openai.APITimeoutError as exc:
            raise LLMProviderError(
                "OpenAI structured call timed out", failure_class="availability"
            ) from exc
        except openai.RateLimitError as exc:
            raise LLMProviderError(
                "OpenAI rate limited the structured call", failure_class="availability"
            ) from exc
        except (openai.AuthenticationError, openai.PermissionDeniedError) as exc:
            raise LLMProviderError(
                "OpenAI rejected the structured call credentials", failure_class="availability"
            ) from exc
        except openai.OpenAIError as exc:
            raise LLMProviderError(
                "OpenAI structured call failed", failure_class="availability"
            ) from exc

        content, finish_reason, refusal = _read_first_choice(response)
        return _decode_body(
            provider=self.name,
            model=self._model,
            content=content,
            finish_reason=finish_reason,
            refusal=refusal,
        )

    async def generate_turn(
        self,
        *,
        messages: list[dict],
        tools: list[dict],
        tool_choice: str | dict,
    ) -> AssistantTurn:
        try:
            response = await self._client.chat.completions.create(
                model=self._model,
                messages=messages,
                tools=tools,
                tool_choice=tool_choice,
                # A reasoning model (e.g. gpt-6-luna) rejects function tools on
                # /v1/chat/completions unless reasoning_effort is "none"; set it so the tool turn
                # is accepted. Non-reasoning models accept "none" as a no-op.
                reasoning_effort="none",
            )
        except openai.APITimeoutError as exc:
            raise LLMProviderError(
                "OpenAI tool turn timed out", failure_class="availability"
            ) from exc
        except openai.RateLimitError as exc:
            raise LLMProviderError(
                "OpenAI rate limited the tool turn", failure_class="availability"
            ) from exc
        except (openai.AuthenticationError, openai.PermissionDeniedError) as exc:
            raise LLMProviderError(
                "OpenAI rejected the tool turn credentials", failure_class="availability"
            ) from exc
        except openai.OpenAIError as exc:
            raise LLMProviderError(
                "OpenAI tool turn failed", failure_class="availability"
            ) from exc

        return _build_assistant_turn(provider=self.name, model=self._model, response=response)

    async def aclose(self) -> None:
        await self._client.close()


class GroqStructuredProvider:
    """Groq chat completions constrained by a strict JSON schema."""

    # The configured Groq extraction chain is text-only. Image calls must never
    # silently fall back to it and lose their visual context.
    supports_images = False

    def __init__(self, client: groq.AsyncGroq, *, model: str) -> None:
        self._client = client
        self._model = model

    @property
    def name(self) -> str:
        return GROQ_PROVIDER_NAME

    @property
    def model(self) -> str:
        return self._model

    async def generate_structured(
        self,
        *,
        instruction: str,
        user_content: str,
        json_schema: dict,
        schema_name: str,
        images: Sequence[LLMImage] = (),
    ) -> dict:
        if images:
            raise LLMProviderError(f"{self.name}/{self.model} is not configured for image input")
        try:
            response = await self._client.chat.completions.create(
                model=self._model,
                messages=_build_messages(instruction, user_content),
                response_format=_build_response_format(json_schema, schema_name),
            )
        except groq.APITimeoutError as exc:
            raise LLMProviderError(
                "Groq structured call timed out", failure_class="availability"
            ) from exc
        except groq.RateLimitError as exc:
            raise LLMProviderError(
                "Groq rate limited the structured call", failure_class="availability"
            ) from exc
        except (groq.AuthenticationError, groq.PermissionDeniedError) as exc:
            raise LLMProviderError(
                "Groq rejected the structured call credentials", failure_class="availability"
            ) from exc
        except groq.GroqError as exc:
            raise LLMProviderError(
                "Groq structured call failed", failure_class="availability"
            ) from exc

        content, finish_reason, refusal = _read_first_choice(response)
        return _decode_body(
            provider=self.name,
            model=self._model,
            content=content,
            finish_reason=finish_reason,
            refusal=refusal,
        )

    async def generate_turn(
        self,
        *,
        messages: list[dict],
        tools: list[dict],
        tool_choice: str | dict,
    ) -> AssistantTurn:
        try:
            response = await self._client.chat.completions.create(
                model=self._model,
                messages=messages,
                tools=tools,
                tool_choice=tool_choice,
            )
        except groq.APITimeoutError as exc:
            raise LLMProviderError(
                "Groq tool turn timed out", failure_class="availability"
            ) from exc
        except groq.RateLimitError as exc:
            raise LLMProviderError(
                "Groq rate limited the tool turn", failure_class="availability"
            ) from exc
        except (groq.AuthenticationError, groq.PermissionDeniedError) as exc:
            raise LLMProviderError(
                "Groq rejected the tool turn credentials", failure_class="availability"
            ) from exc
        except groq.GroqError as exc:
            raise LLMProviderError(
                "Groq tool turn failed", failure_class="availability"
            ) from exc

        return _build_assistant_turn(provider=self.name, model=self._model, response=response)

    async def aclose(self) -> None:
        await self._client.close()


def _build_messages(
    instruction: str, user_content: str, images: Sequence[LLMImage] = (),
) -> list[dict[str, Any]]:
    content: str | list[dict[str, Any]] = user_content
    if images:
        content = [{"type": "text", "text": user_content}]
        for image in images:
            image_url = f"data:{image.mime_type};base64," + base64.b64encode(image.data).decode("ascii")
            content.append({"type": "image_url", "image_url": {"url": image_url}})
    return [
        {"role": "system", "content": instruction},
        {"role": "user", "content": content},
    ]


def _build_response_format(json_schema: dict, schema_name: str) -> dict[str, Any]:
    return {
        "type": "json_schema",
        "json_schema": {
            "name": schema_name,
            "strict": True,
            "schema": json_schema,
        },
    }


def _read_first_choice(response: Any) -> tuple[str | None, str | None, str | None]:
    choices = getattr(response, "choices", None) or ()
    if not choices:
        return None, None, None
    choice = choices[0]
    # `refusal` is an OpenAI field set when the model declines; Groq has no such attribute,
    # so `getattr` yields None there and the refusal check downstream is a no-op (M1, F1).
    refusal = getattr(choice.message, "refusal", None)
    return choice.message.content, choice.finish_reason, refusal


def _read_turn_choice(response: Any) -> Any | None:
    choices = getattr(response, "choices", None) or ()
    if not choices:
        return None
    return choices[0]


def _build_assistant_turn(*, provider: str, model: str, response: Any) -> AssistantTurn:
    """Map one SDK response into a provider-neutral `AssistantTurn`.

    Logs the turn boundary, rejects a truncated turn (so the funnel falls back and the
    half-built tool call is never executed), and rejects a turn with neither content nor
    tool calls as an empty provider response.
    """
    choice = _read_turn_choice(response)
    message = getattr(choice, "message", None)
    finish_reason = getattr(choice, "finish_reason", None)
    content = getattr(message, "content", None)
    raw_tool_calls = getattr(message, "tool_calls", None) or ()
    tool_calls = tuple(
        ToolCall(id=call.id, name=call.function.name, arguments=call.function.arguments)
        for call in raw_tool_calls
    )

    logger.info(
        json.dumps(
            {
                "event": "llm.generate_turn",
                "timestamp": _timestamp(),
                "provider": provider,
                "model": model,
                "finish_reason": finish_reason,
                "tool_call_count": len(tool_calls),
                "content_length": len(content or ""),
            }
        )
    )
    logger.debug(
        json.dumps(
            {
                "event": "llm.generate_turn.content",
                "provider": provider,
                "model": model,
                "content": content,
                "tool_calls": [
                    {"name": call.name, "arguments": call.arguments} for call in tool_calls
                ],
            }
        )
    )

    if finish_reason == _TRUNCATED_FINISH_REASON:
        raise LLMResponseTruncatedError(
            f"{provider} hit the token limit before completing the tool turn"
        )
    if not content and not tool_calls:
        raise LLMProviderError(
            f"{provider} returned an empty tool turn", failure_class="content"
        )

    appended_message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        appended_message["tool_calls"] = [
            {
                "id": call.id,
                "type": "function",
                "function": {"name": call.name, "arguments": call.arguments},
            }
            for call in tool_calls
        ]
    return AssistantTurn(
        provider=provider,
        finish_reason=finish_reason,
        content=content,
        tool_calls=tool_calls,
        message=appended_message,
    )


def _decode_body(
    *,
    provider: str,
    model: str,
    content: str | None,
    finish_reason: str | None,
    refusal: str | None = None,
) -> dict:
    logger.info(
        json.dumps(
            {
                "event": "llm.generate_structured",
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "provider": provider,
                "model": model,
                "finish_reason": finish_reason,
                "response_length": len(content or ""),
            }
        )
    )
    logger.debug(
        json.dumps(
            {
                "event": "llm.generate_structured.content",
                "provider": provider,
                "model": model,
                "content": content,
            }
        )
    )

    if finish_reason == _TRUNCATED_FINISH_REASON:
        raise LLMResponseTruncatedError(
            f"{provider} hit the token limit before completing the body"
        )
    # M1: a decline or a filtered/abnormal stop is a provider failure, so the funnel falls
    # back even when partial content would otherwise decode. Refusal is checked first because
    # a declined turn can still carry a non-`stop` finish reason.
    if refusal:
        raise LLMProviderError(
            f"{provider} returned a refusal instead of a body", failure_class="content"
        )
    if finish_reason not in (None, _CLEAN_FINISH_REASON):
        raise LLMProviderError(
            f"{provider} returned an abnormal finish_reason {finish_reason!r}",
            failure_class="content",
        )
    if not content:
        raise LLMProviderError(f"{provider} returned an empty body", failure_class="content")

    try:
        body = json.loads(content)
    except json.JSONDecodeError as exc:
        raise LLMProviderError(
            f"{provider} returned a body that is not valid JSON", failure_class="content"
        ) from exc
    if not isinstance(body, dict):
        raise LLMProviderError(
            f"{provider} returned a JSON value that is not an object", failure_class="content"
        )
    return body


def create_openai_provider(
    settings: Settings, *, model: str | None = None, supports_images: bool = False,
) -> OpenAIStructuredProvider:
    """Authenticated OpenAI adapter bound to the configured extraction model."""
    try:
        client = openai.AsyncOpenAI(api_key=settings.openai_api_key)
    except openai.OpenAIError as exc:
        raise LLMProviderError("OpenAI client could not be built; check OPENAI_API_KEY") from exc
    return OpenAIStructuredProvider(
        client, model=model or settings.openai_extraction_model, supports_images=supports_images,
    )


def create_groq_provider(settings: Settings) -> GroqStructuredProvider:
    """Authenticated Groq adapter bound to the configured extraction model."""
    try:
        client = groq.AsyncGroq(api_key=settings.groq_api_key)
    except groq.GroqError as exc:
        raise LLMProviderError("Groq client could not be built; check GROQ_API_KEY") from exc
    return GroqStructuredProvider(client, model=settings.groq_extraction_model)


_PROVIDER_FACTORIES: dict[str, Callable[[Settings], StructuredLLMProvider]] = {
    OPENAI_PROVIDER_NAME: create_openai_provider,
    GROQ_PROVIDER_NAME: create_groq_provider,
}


def create_llm_providers(settings: Settings) -> tuple[StructuredLLMProvider, ...]:
    """Build the provider chain in the order LLM_PROVIDER_ORDER names them."""
    names = [name.strip().lower() for name in settings.llm_provider_order.split(",")]
    ordered = tuple(name for name in dict.fromkeys(names) if name)
    if not ordered:
        raise ValueError("LLM_PROVIDER_ORDER must name at least one provider")

    unknown = [name for name in ordered if name not in _PROVIDER_FACTORIES]
    if unknown:
        known = ", ".join(sorted(_PROVIDER_FACTORIES))
        raise ValueError(
            f"LLM_PROVIDER_ORDER names unknown providers {unknown}; known providers are {known}"
        )

    return tuple(_PROVIDER_FACTORIES[name](settings) for name in ordered)


class StructuredLLMCaller:
    """The shared OpenAI-then-Groq chain for both R1 and R2.

    It exposes the structured call (the funnel lifted out of R1's `_call_providers`) and a
    tool turn, both over the same bound provider order and the same fallback rule: fall back
    only on `LLMProviderError` (including a truncated body/turn), never for a
    returned-but-unwanted body. The service decides the `stage` and the typed error class, so
    this client layer stays free of any `services`-owned exception.
    """

    def __init__(self, providers: Sequence[StructuredLLMProvider]) -> None:
        self._providers = tuple(providers)
        self._closed = False

    @property
    def providers(self) -> tuple[StructuredLLMProvider, ...]:
        return self._providers

    async def call_structured(
        self,
        *,
        instruction: str,
        user_content: str,
        json_schema: dict,
        schema_name: str,
        stage: str,
        provider_error_cls: type[Exception],
        images: Sequence[LLMImage] = (),
    ) -> tuple[dict, str]:
        """Try providers in the bound order; return the first body or a typed provider error."""
        if not isinstance(instruction, str) or not isinstance(user_content, str):
            raise ValueError("instruction and user_content must be strings; pass images separately")
        images = tuple(images)
        if any(not isinstance(image, LLMImage) for image in images):
            raise ValueError("images must contain LLMImage values")
        body: dict | None = None
        answered_by: str | None = None
        failure_classes: list[LLMFailureClass] = []

        for provider in self._providers:
            try:
                if images and not getattr(provider, "supports_images", False):
                    raise LLMProviderError(
                        f"{provider.name}/{provider.model} is not configured for image input"
                    )
                # Preserve the original invocation for existing text-only providers/test doubles.
                image_arguments = {"images": images} if images else {}
                body = await provider.generate_structured(
                    instruction=instruction,
                    user_content=user_content,
                    json_schema=json_schema,
                    schema_name=schema_name,
                    **image_arguments,
                )
            except LLMProviderError as exc:
                # The adapter wraps the SDK error; the SDK's own message (for example an
                # HTTP 400 naming a rejected schema path) is only on __cause__.
                detail = str(exc)
                if exc.__cause__ is not None:
                    detail = f"{detail} | cause: {type(exc.__cause__).__name__}: {exc.__cause__}"
                logger.info(
                    json.dumps(
                        {
                            "event": LLM_PROVIDER_ATTEMPT_EVENT,
                            "timestamp": _timestamp(),
                            "stage": stage,
                            "provider": provider.name,
                            "model": provider.model,
                            "outcome": "failed",
                            "failure_class": exc.failure_class,
                            "detail": detail,
                        }
                    )
                )
                failure_classes.append(exc.failure_class)
                continue

            answered_by = provider.name
            logger.info(
                json.dumps(
                    {
                        "event": LLM_PROVIDER_ATTEMPT_EVENT,
                        "timestamp": _timestamp(),
                        "stage": stage,
                        "provider": provider.name,
                        "model": provider.model,
                        "outcome": "answered",
                    }
                )
            )
            break

        if body is None or answered_by is None:
            logger.info(
                json.dumps(
                    {
                        "event": "llm_provider.rejected",
                        "timestamp": _timestamp(),
                        "stage": stage,
                        "reason": "no_provider_answered",
                        "attempted": [provider.name for provider in self._providers],
                        "cause": _chain_cause(failure_classes),
                    }
                )
            )
            _raise_exhausted(
                provider_error_cls,
                f"No LLM provider returned a {stage} body",
                stage,
                failure_classes,
            )

        logger.debug(
            json.dumps(
                {
                    "event": LLM_PROVIDER_RAW_BODY_EVENT,
                    "stage": stage,
                    "provider": answered_by,
                    "body": body,
                }
            )
        )
        return body, answered_by

    async def call_turn(
        self,
        *,
        messages: list[dict],
        tools: list[dict],
        tool_choice: str | dict,
        stage: str,
        provider_error_cls: type[Exception],
    ) -> AssistantTurn:
        """Try providers in the bound order; return the first assistant turn or a typed error."""
        failure_classes: list[LLMFailureClass] = []
        for provider in self._providers:
            try:
                turn = await provider.generate_turn(
                    messages=messages,
                    tools=tools,
                    tool_choice=tool_choice,
                )
            except LLMProviderError as exc:
                detail = str(exc)
                if exc.__cause__ is not None:
                    detail = f"{detail} | cause: {type(exc.__cause__).__name__}: {exc.__cause__}"
                logger.info(
                    json.dumps(
                        {
                            "event": LLM_PROVIDER_ATTEMPT_EVENT,
                            "timestamp": _timestamp(),
                            "stage": stage,
                            "provider": provider.name,
                            "model": provider.model,
                            "outcome": "failed",
                            "failure_class": exc.failure_class,
                            "detail": detail,
                        }
                    )
                )
                failure_classes.append(exc.failure_class)
                continue

            logger.info(
                json.dumps(
                    {
                        "event": LLM_PROVIDER_ATTEMPT_EVENT,
                        "timestamp": _timestamp(),
                        "stage": stage,
                        "provider": provider.name,
                        "model": provider.model,
                        "outcome": "answered",
                    }
                )
            )
            return turn

        logger.info(
            json.dumps(
                {
                    "event": "llm_provider.rejected",
                    "timestamp": _timestamp(),
                    "stage": stage,
                    "reason": "no_provider_answered",
                    "attempted": [provider.name for provider in self._providers],
                    "cause": _chain_cause(failure_classes),
                }
            )
        )
        _raise_exhausted(
            provider_error_cls,
            f"No LLM provider returned a {stage} tool turn",
            stage,
            failure_classes,
        )

    async def aclose(self) -> None:
        """Close each provider's HTTP session once; safe to call more than once."""
        if self._closed:
            return
        self._closed = True
        for provider in self._providers:
            await provider.aclose()


def create_structured_llm_caller(settings: Settings) -> StructuredLLMCaller:
    """Composition root for the shared caller: bind the chain LLM_PROVIDER_ORDER names."""
    return StructuredLLMCaller(create_llm_providers(settings))


def create_image_llm_caller(settings: Settings) -> StructuredLLMCaller:
    """Separate UI-agent chain; never borrows the text extraction models as fallbacks."""
    if not settings.openai_image_model or not settings.openai_image_model.strip():
        raise ValueError("OPENAI_IMAGE_MODEL must be set to enable the UI agent")
    return StructuredLLMCaller((create_openai_provider(
        settings, model=settings.openai_image_model.strip(), supports_images=True,
    ),))
