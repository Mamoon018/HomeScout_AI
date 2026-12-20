"""Offline regression coverage for the merged settings and validation errors."""

import pytest
from pydantic import ValidationError

from src.core.config import Settings


@pytest.fixture
def settings_env(monkeypatch):
    # Isolate these tests from shell configuration and the developer's .env file.
    for field in Settings.model_fields.values():
        if isinstance(field.validation_alias, str):
            monkeypatch.delenv(field.validation_alias, raising=False)
    for name, value in {
        "SUPABASE_URL": "https://example.invalid",
        "SUPABASE_PUBLISHABLE_KEY": "test-publishable",
        "GOOGLE_MAPS_API": "test-maps",
        "OPENAI_API_KEY": "test-openai",
        "GROQ_API_KEY": "test-groq",
    }.items():
        monkeypatch.setenv(name, value)
    return monkeypatch


def test_optional_feature_settings_keep_existing_startup_defaults(settings_env):
    settings = Settings(_env_file=None)

    assert settings.apartment_ws_origins == ""
    assert not settings.apartment_search_simulator_enabled
    assert not settings.apartment_search_fake_enabled
    assert settings.apartment_search_fake_scenario == "happy"
    assert settings.openai_image_model is None
    assert settings.supabase_jwt_issuer == "https://example.invalid/auth/v1"
    assert settings.supabase_jwks_url.endswith("/auth/v1/.well-known/jwks.json")


def test_feature_environment_values_remain_available_to_consumers(settings_env):
    overrides = {
        "APARTMENT_WS_ORIGINS": "https://app.example.invalid",
        "APARTMENT_WS_AUTH_TIMEOUT": "7",
        "APARTMENT_WS_PING_INTERVAL": "15",
        "APARTMENT_WS_PONG_TIMEOUT": "8",
        "APARTMENT_WS_HEADER_LIMIT": "4096",
        "APARTMENT_WS_IMAGE_LIMIT": "1048576",
        "APARTMENT_WS_MAP_LIMIT": "524288",
        "APARTMENT_SEARCH_SIMULATOR_ENABLED": "true",
        "APARTMENT_SEARCH_FAKE_ENABLED": "true",
        "APARTMENT_SEARCH_FAKE_SCENARIO": "waiting",
        "OPENAI_IMAGE_MODEL": "test-image-model",
        "OPENAI_EXTRACTION_MODEL": "test-text-model",
    }
    for name, value in overrides.items():
        settings_env.setenv(name, value)

    settings = Settings(_env_file=None)

    assert settings.apartment_ws_origins == "https://app.example.invalid"
    assert settings.apartment_ws_auth_timeout == 7
    assert settings.apartment_ws_ping_interval == 15
    assert settings.apartment_ws_pong_timeout == 8
    assert settings.apartment_ws_header_limit == 4096
    assert settings.apartment_ws_image_limit == 1048576
    assert settings.apartment_ws_map_limit == 524288
    assert settings.apartment_search_simulator_enabled
    assert settings.apartment_search_fake_enabled
    assert settings.apartment_search_fake_scenario == "waiting"
    assert settings.openai_image_model == "test-image-model"
    assert settings.openai_extraction_model == "test-text-model"


@pytest.mark.parametrize("name,value", [
    ("APARTMENT_WS_AUTH_TIMEOUT", "0"),
    ("APARTMENT_WS_AUTH_TIMEOUT", "31"),
    ("APARTMENT_WS_PING_INTERVAL", "21"),
    ("APARTMENT_WS_PONG_TIMEOUT", "21"),
    ("APARTMENT_WS_HEADER_LIMIT", "65537"),
    ("APARTMENT_WS_IMAGE_LIMIT", "8388609"),
    ("APARTMENT_WS_MAP_LIMIT", "2097153"),
    ("APARTMENT_SEARCH_FAKE_SCENARIO", "private-invalid-scenario"),
])
def test_invalid_feature_values_still_fail_without_echoing_inputs(settings_env, name, value):
    settings_env.setenv(name, value)

    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None)

    assert name in str(error.value)
    assert error.value.errors()[0]["loc"] == (name,)
    assert "input_value=" not in str(error.value)
    assert "private-invalid-scenario" not in str(error.value)


def test_missing_required_setting_does_not_echo_other_configuration(settings_env):
    sentinel = "https://private-settings-value.example.invalid"
    settings_env.setenv("SUPABASE_URL", sentinel)
    settings_env.delenv("GROQ_API_KEY")

    with pytest.raises(ValidationError) as error:
        Settings(_env_file=None)

    assert "GROQ_API_KEY" in str(error.value)
    assert "Field required" in str(error.value)
    assert sentinel not in str(error.value)
    assert "input_value=" not in str(error.value)
