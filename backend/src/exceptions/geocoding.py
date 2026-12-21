"""Failures at the standalone Google Geocoding boundary."""


class GeocodingClientError(Exception):
    """Base error; messages never include credentials or provider response text."""


class GeocodingInvalidRequestError(GeocodingClientError):
    """Invalid address or request parameters."""


class GeocodingAccessError(GeocodingClientError):
    """Authentication, API enablement or application restrictions rejected access."""


class GeocodingRateLimitError(GeocodingClientError):
    """Google rejected the request for quota or rate limiting."""


class GeocodingTimeoutError(GeocodingClientError):
    """A request timed out."""


class GeocodingServiceError(GeocodingClientError):
    """Transport or upstream service failure."""


class GeocodingResponseError(GeocodingClientError):
    """Google returned malformed or unsupported response data."""
