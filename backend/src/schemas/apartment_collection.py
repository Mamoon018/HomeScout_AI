"""Queue and final-only collection saves, separate from ranked TaskResults."""

import base64
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StrictInt, model_validator

from src.schemas.apartment_search_sites import Contract
from src.schemas.apartment_target_sites import is_supported_source_url

MAX_LISTINGS = 1000
MAX_SAVE_BYTES = 64 * 1024 * 1024


class QueueEntry(Contract):
    url: str = Field(min_length=1, max_length=8192)
    ss_id: UUID

    @model_validator(mode="after")
    def source_url(self):
        if not is_supported_source_url(self.url):
            raise ValueError("Expected an observed HTTPS listing URL from a supported target site")
        return self


class QueueSave(Contract):
    kind: Literal["queue"]
    entries: list[QueueEntry] = Field(max_length=MAX_LISTINGS)
    evidence: Literal["end_marker", "zero_results", "total_reconciled"]
    expected_total: StrictInt | None = Field(default=None, ge=0, le=MAX_LISTINGS)
    explanation: str = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def complete_queue(self):
        if len({e.url for e in self.entries}) != len(self.entries):
            raise ValueError("Queue URLs must be unique")
        if self.evidence == "zero_results" and self.entries:
            raise ValueError("Zero-results evidence requires an empty queue")
        if self.evidence == "total_reconciled" and self.expected_total != len(self.entries):
            raise ValueError("Observed total must match queue size")
        return self


class CollectedListing(Contract):
    url: str = Field(min_length=1, max_length=8192)
    captured_at: datetime
    status: Literal["success", "failure"]
    text: str | None = Field(default=None, max_length=200000)
    screenshot: str | None = Field(default=None, max_length=12 * 1024 * 1024)
    reason: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def capture_outcome(self):
        if self.captured_at.tzinfo is None:
            raise ValueError("Capture time requires a timezone")
        if self.status == "success":
            if not self.text or not self.text.strip() or not self.screenshot or self.reason:
                raise ValueError("Success requires readable text and PNG screenshot only")
            prefix = "data:image/png;base64,"
            if not self.screenshot.startswith(prefix):
                raise ValueError("Expected a PNG data URL")
            image = base64.b64decode(self.screenshot[len(prefix):], validate=True)
            if not image.startswith(b"\x89PNG\r\n\x1a\n") or len(image) > 8 * 1024 * 1024:
                raise ValueError("Invalid or oversized PNG")
        elif not self.reason or self.text is not None or self.screenshot is not None:
            raise ValueError("Failure requires a reason and no capture artifacts")
        return self


class DataSave(Contract):
    kind: Literal["data"]
    listings: list[CollectedListing] = Field(max_length=MAX_LISTINGS)

    @model_validator(mode="after")
    def unique_outcomes(self):
        if len({e.url for e in self.listings}) != len(self.listings):
            raise ValueError("Each queued listing requires exactly one outcome")
        return self


CollectionSave = Annotated[QueueSave | DataSave, Field(discriminator="kind")]


class SaveAcknowledgement(Contract):
    task_id: UUID
    kind: Literal["queue", "data"]
    saved: Literal[True]
    successful: int = Field(ge=0)
    failed: int = Field(ge=0)


class StuckReport(Contract):
    ss_id: UUID
    phase: Literal["filtering", "queue_discovery", "queue_save", "collecting", "data_save"]
    reason: str = Field(min_length=1, max_length=500)
