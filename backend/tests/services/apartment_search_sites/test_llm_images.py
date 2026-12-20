"""Offline request inspection; SDK methods are fakes and never access the network."""

import base64
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from src.clients.llm_provider import (
    GroqStructuredProvider, LLMImage, OpenAIStructuredProvider, StructuredLLMCaller,
    _build_messages, create_image_llm_caller, create_structured_llm_caller,
)
from src.core.config import Settings
from src.exceptions.apartment_search_sites import UIAgentProviderError
from src.exceptions.llm import LLMProviderError


PNG = b"\x89PNG\r\n\x1a\n" + b"offline-fixture"
CALL = dict(instruction="Read the capture", user_content="Choose one action",
            json_schema={"type": "object"}, schema_name="action",
            stage="ui_agent_action", provider_error_cls=UIAgentProviderError)


def sdk_client(body='{"ok":true}'):
    response = SimpleNamespace(choices=[SimpleNamespace(
        finish_reason="stop", message=SimpleNamespace(content=body, refusal=None),
    )])
    create = AsyncMock(return_value=response)
    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)), close=AsyncMock())


async def test_multiple_images_are_encoded_without_changing_png_bytes():
    client = sdk_client()
    provider = OpenAIStructuredProvider(client, model="image-model", supports_images=True)
    images = [LLMImage(PNG), LLMImage(PNG + b"second")]
    body, name = await StructuredLLMCaller([provider]).call_structured(**CALL, images=images)
    assert body == {"ok": True} and name == "openai"
    arguments = client.chat.completions.create.call_args.kwargs
    assert arguments["model"] == "image-model"
    assert arguments["response_format"]["json_schema"]["strict"] is True
    content = arguments["messages"][1]["content"]
    assert content[0] == {"type": "text", "text": CALL["user_content"]}
    for block, original in zip(content[1:], images, strict=True):
        assert block["type"] == "image_url"
        prefix, encoded = block["image_url"]["url"].split(",", 1)
        assert prefix == "data:image/png;base64"
        assert base64.b64decode(encoded) == original.data


async def test_text_call_keeps_original_message_shape_and_signature():
    assert _build_messages("i", "u") == [{"role": "system", "content": "i"}, {"role": "user", "content": "u"}]
    # Existing providers/test doubles do not need an images argument for text calls.
    class TextProvider:
        name, model = "text", "text-model"

        async def generate_structured(self, *, instruction, user_content, json_schema, schema_name):
            return {"text": True}

    assert await StructuredLLMCaller([TextProvider()]).call_structured(**CALL) == ({"text": True}, "text")


async def test_image_fallback_skips_text_providers_and_keeps_all_images():
    text_client, failed_client, good_client = sdk_client(), sdk_client(), sdk_client()
    failed_client.chat.completions.create.return_value.choices[0].message.refusal = "Declined"
    caller = StructuredLLMCaller([
        GroqStructuredProvider(text_client, model="text-only"),
        OpenAIStructuredProvider(failed_client, model="image-primary", supports_images=True),
        OpenAIStructuredProvider(good_client, model="image-fallback", supports_images=True),
    ])
    assert (await caller.call_structured(**CALL, images=[LLMImage(PNG)]))[0] == {"ok": True}
    text_client.chat.completions.create.assert_not_awaited()
    assert failed_client.chat.completions.create.call_args.kwargs["messages"] == good_client.chat.completions.create.call_args.kwargs["messages"]


async def test_image_request_cannot_fall_back_to_text_only():
    client = sdk_client()
    caller = StructuredLLMCaller([OpenAIStructuredProvider(client, model="text-model")])
    with pytest.raises(UIAgentProviderError) as error:
        await caller.call_structured(**CALL, images=[LLMImage(PNG)])
    assert error.value.stage == "ui_agent_action"
    client.chat.completions.create.assert_not_awaited()
    with pytest.raises(LLMProviderError, match="not configured for image input"):
        await caller.providers[0].generate_structured(instruction="i", user_content="u", json_schema={},
                                                     schema_name="s", images=[LLMImage(PNG)])


@pytest.mark.parametrize("data,mime", [
    (b"", "image/png"), ("not bytes", "image/png"), (PNG, "image/jpeg"),
    (PNG, "text/plain"), (b"x" * (8 * 1024 * 1024 + 1), "image/png"),
], ids=["empty", "not-bytes", "mismatched-mime", "unsupported-mime", "oversized"])
def test_invalid_images_are_rejected_locally(data, mime):
    with pytest.raises(ValueError):
        LLMImage(data, mime)


async def test_raw_image_values_and_nontext_content_are_rejected_before_provider_call():
    client = sdk_client()
    caller = StructuredLLMCaller([OpenAIStructuredProvider(client, model="image", supports_images=True)])
    with pytest.raises(ValueError, match="LLMImage"):
        await caller.call_structured(**CALL, images=[PNG])
    with pytest.raises(ValueError, match="must be strings"):
        await caller.call_structured(**{**CALL, "user_content": []})
    client.chat.completions.create.assert_not_awaited()


async def test_environment_model_is_separate_from_extraction_and_clients_close_once(monkeypatch):
    values = dict(SUPABASE_URL="https://example.invalid", SUPABASE_PUBLISHABLE_KEY="test",
                  GOOGLE_MAPS_API="test", OPENAI_API_KEY="test", GROQ_API_KEY="test",
                  OPENAI_EXTRACTION_MODEL="extract", GROQ_EXTRACTION_MODEL="groq-extract",
                  LLM_PROVIDER_ORDER="openai,groq")
    monkeypatch.setenv("OPENAI_IMAGE_MODEL", "chosen-image-model")
    settings = Settings(_env_file=None, **values)
    clients = []

    def create(**kwargs):
        client = sdk_client()
        clients.append(client)
        return client

    with patch("src.clients.llm_provider.openai.AsyncOpenAI", side_effect=create), \
         patch("src.clients.llm_provider.groq.AsyncGroq", side_effect=create):
        images = create_image_llm_caller(settings)
        text = create_structured_llm_caller(settings)
    assert [(p.name, p.model) for p in images.providers] == [("openai", "chosen-image-model")]
    assert [p.model for p in text.providers] == ["extract", "groq-extract"]
    assert images.providers[0].supports_images
    assert not any(p.supports_images for p in text.providers)
    await images.aclose()
    await images.aclose()
    await text.aclose()
    for client in clients:
        client.close.assert_awaited_once()


@pytest.mark.parametrize("model", [None, "", "  "])
def test_missing_image_model_fails_before_client_creation(model):
    with patch("src.clients.llm_provider.openai.AsyncOpenAI") as client:
        with pytest.raises(ValueError, match="OPENAI_IMAGE_MODEL"):
            create_image_llm_caller(SimpleNamespace(openai_image_model=model))
        client.assert_not_called()
