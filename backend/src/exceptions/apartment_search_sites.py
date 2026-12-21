"""Safe errors exposed by the apartment lifecycle boundary."""

from uuid import UUID


class ApartmentTaskError(Exception):
    code = "task_error"
    http_status = 500

    def __init__(self, message: str, *, code: str | None = None, task_id: UUID | None = None):
        super().__init__(message)
        self.code = code or self.code
        self.task_id = task_id


class TaskConflictError(ApartmentTaskError):
    code = "task_conflict"
    http_status = 409


class TaskNotFoundError(ApartmentTaskError):
    code = "task_not_found"
    http_status = 404


class TaskStoreError(ApartmentTaskError):
    code = "task_storage_unavailable"
    http_status = 503


class ProcessingUnavailableError(ApartmentTaskError):
    code = "processing_unavailable"
    http_status = 503


class ResultsNotReadyError(TaskConflictError):
    code = "results_not_ready"


class TaskResultError(ApartmentTaskError):
    code = "task_results_unavailable"
    http_status = 503


class ActionProtocolError(Exception):
    """Safe WebSocket reject reason; raw payloads are never exposed."""

    def __init__(self, reason: str, *, task_id=None, ss_id=None, diagnostics: dict | None = None):
        super().__init__(reason)
        self.reason, self.task_id, self.ss_id = reason, task_id, ss_id
        # Server-only metadata; the public WebSocket rejection remains unchanged.
        self.diagnostics = diagnostics or {}


class ActionStoreError(Exception):
    """A durable outcome could not be established."""


class UIAgentProviderError(Exception):
    """The configured image-provider chain could not produce a UI action."""

    def __init__(self, message: str, *, stage: str):
        super().__init__(message)
        self.stage = stage
