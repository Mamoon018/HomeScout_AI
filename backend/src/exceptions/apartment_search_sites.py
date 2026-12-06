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
