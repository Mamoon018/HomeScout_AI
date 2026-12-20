"""Supported homepage identities and observed HTTPS source URL validation."""

from typing import Literal
from urllib.parse import urlsplit

SupportedTargetSite = Literal["https://www.apartments.com/", "https://www.wg-gesucht.de/"]
TARGET_HOSTS = frozenset({"www.apartments.com", "www.wg-gesucht.de"})


def is_supported_source_url(value: str) -> bool:
    try:
        parsed = urlsplit(value)
        return (parsed.scheme == "https" and parsed.hostname in TARGET_HOSTS
                and not parsed.username and not parsed.password and parsed.port in (None, 443)
                and not any(c.isspace() for c in value) and "\\" not in value)
    except ValueError:
        return False
