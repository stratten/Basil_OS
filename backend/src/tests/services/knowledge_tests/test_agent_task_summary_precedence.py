import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
    extract_result_preview,
    extract_result_text,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_tasks.summary_backfill import (
    extract_agent_task_preview,
)


@pytest.mark.parametrize(
    "extract_preview",
    [extract_result_preview, extract_agent_task_preview],
)
def test_summary_prefers_finalizer_preview_and_files_over_top_level(extract_preview):
    preview, file_count = extract_preview({
        "message": "Stale top-level status",
        "files": [{"name": "stale.txt"}],
        "finalizer_result": {
            "summary_text": "Canonical final result",
            "result_payload": {
                "message": "Canonical payload result",
                "files": [{"name": "current.txt"}, {"name": "other.txt"}],
            },
        },
    })

    assert preview == "Canonical payload result"
    assert file_count == 2


@pytest.mark.parametrize(
    "extract_preview",
    [extract_result_preview, extract_agent_task_preview],
)
def test_summary_falls_back_to_top_level_when_finalizer_omits_files(extract_preview):
    preview, file_count = extract_preview({
        "message": "Historical top-level result",
        "files": [{"name": "legacy.txt"}],
        "finalizer_result": {
            "summary_text": "Canonical final result",
            "result_payload": {"message": "Canonical payload result"},
        },
    })

    assert preview == "Canonical payload result"
    assert file_count == 1


def test_backfill_uses_the_write_path_preview_function_itself():
    assert extract_agent_task_preview is extract_result_preview


def test_result_text_keeps_markdown_and_line_breaks_that_the_preview_flattens():
    full = "## Findings\n\n- first point\n- second point\n\n" + ("Long closing paragraph. " * 20)
    result_data = {"finalizer_result": {"result_payload": {"message": full}}}

    assert extract_result_text(result_data) == full
    preview, _ = extract_result_preview(result_data)
    assert "\n" not in preview
    assert preview.startswith("## Findings - first point - second point")
    assert len(preview) == 160


def test_result_text_follows_the_same_precedence_as_the_preview():
    assert extract_result_text({
        "message": "Top-level",
        "finalizer_result": {"summary_text": "Canonical summary"},
    }) == "Canonical summary"
    assert extract_result_text({"message": "Top-level", "result": "Other"}) == "Top-level"
    assert extract_result_text({"failure_info": {"error": "It broke"}}) == "It broke"


@pytest.mark.parametrize("result_data", [None, "text", [], {}, {"message": "   "}, {"message": {"nested": "dict"}}])
def test_result_text_is_none_without_a_text_result(result_data):
    assert extract_result_text(result_data) is None

