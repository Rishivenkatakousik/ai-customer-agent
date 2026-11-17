import pytest
from pydantic import ValidationError

from app.config import REPO_ROOT, Settings

BASE = {"ai_database_url": "postgresql://x", "service_token": "t" * 40, "_env_file": None}


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("info", "INFO"),
        ("warn", "WARNING"),
        ("WARNING", "WARNING"),
        ("fatal", "CRITICAL"),
        ("trace", "DEBUG"),
        ("silent", "CRITICAL"),
    ],
)
def test_log_level_accepts_the_names_the_node_backend_uses(given, expected):
    assert Settings(**BASE, log_level=given).log_level == expected


def test_an_unknown_log_level_is_rejected_at_startup():
    with pytest.raises(ValidationError, match="log_level"):
        Settings(**BASE, log_level="chatty")


def test_blank_optional_values_count_as_unset():
    settings = Settings(**BASE, openai_api_key="", openai_base_url=" ", langsmith_api_key="")
    assert (settings.openai_api_key, settings.openai_base_url, settings.langsmith_api_key) == (
        None,
        None,
        None,
    )
    assert settings.openai_configured is False


def test_a_relative_upload_dir_is_resolved_from_the_repo_root():
    assert Settings(**BASE, upload_dir="./uploads").upload_dir == REPO_ROOT / "uploads"
    assert str(Settings(**BASE, upload_dir="/data/uploads").upload_dir) == "/data/uploads"


def test_a_short_service_token_is_rejected():
    with pytest.raises(ValidationError, match="service_token"):
        Settings(**{**BASE, "service_token": "short"})
