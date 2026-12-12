"""Closed, versioned apartment lifecycle contracts. Limits are transport bounds, not scoring rules."""

from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_serializer, model_validator


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    @field_serializer("*", check_fields=False, when_used="json")
    def serialize_value(self, value):
        if isinstance(value, datetime):
            return value.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
        return value


class TaskState(StrEnum):
    CREATED = "created"
    COLLECTING = "collecting"
    WAITING = "waiting_for_user"
    ANALYZING = "analyzing"
    COMPLETED = "completed"
    FAILED = "failed"
    STALLED = "stalled"
    CANCELLED = "cancelled"


TERMINAL_STATES = frozenset({TaskState.COMPLETED, TaskState.FAILED, TaskState.STALLED, TaskState.CANCELLED})
BoundedSite = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class TaskInputSnapshot(Contract):
    version: Literal[1] = 1
    requirements: str = Field(min_length=1, max_length=20000)
    target_sites: tuple[BoundedSite, ...] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def nonblank(self):
        if not self.requirements.strip():
            raise ValueError("requirements must not be blank")
        return self


class StartTaskRequest(Contract):
    idempotency_key: UUID
    # Key-only reservation: the extension receives the brief with the task-ID receipt.
    input: TaskInputSnapshot | None = None


class TaskStatus(Contract):
    state: TaskState
    stage: str | None = Field(default=None, max_length=500)
    updated_at: datetime


class TaskReference(TaskStatus):
    task_id: UUID


class ExtensionEvent(Contract):
    status: Literal["working", "needs_login", "done"]
    stage: str | None = Field(default=None, max_length=500)


class ExtensionDirective(Contract):
    directive: Literal["continue", "wait", "stop"]
    state: TaskState
    updated_at: datetime


class SimulatedListing(Contract):
    listing_id: str = Field(min_length=1, max_length=200)
    source: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=500)
    rank: int = Field(ge=1)


class TaskResults(Contract):
    version: Literal[1] = 1
    listings: tuple[SimulatedListing, ...] = Field(max_length=1000)
    market_summary: str = Field(max_length=20000)


class AnalysisHandoff(Contract):
    task_id: UUID
    user_id: UUID
    analysis_token: UUID
    input_snapshot: TaskInputSnapshot | None


class AnalysisOutcome(Contract):
    kind: Literal["complete", "fail"]
    results: TaskResults | None = None
    failure_code: str | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def exclusive_outcome(self):
        if self.kind == "complete" and (self.results is None or self.failure_code is not None):
            raise ValueError("completion requires results only")
        if self.kind == "fail" and (self.results is not None or not self.failure_code):
            raise ValueError("failure requires failure_code only")
        return self


AnalysisCallable = Callable[[AnalysisHandoff], Awaitable[AnalysisOutcome]]


class ExtensionUpdate(Contract):
    directive: ExtensionDirective
    handoff: AnalysisHandoff | None = None


class TaskRecord(TaskReference):
    user_id: UUID
    idempotency_key: UUID
    request_fingerprint: str
    input_snapshot: TaskInputSnapshot | None
    created_at: datetime
    state_entered_at: datetime
    last_seen: datetime
    analysis_token: UUID | None = None
    results: TaskResults | None = None
    result_version: int | None = None
    failure_code: str | None = None


class TaskError(Contract):
    code: str
    error: str
    task_id: UUID | None = None
