from api.core.config.api_settings import settings
from api.services.agent_processing.tools.direct_application_interactions.shared.agent_task_workspace import (
    agent_task_workspaces_root,
    resolve_agent_task_workspace,
)


def test_resolve_agent_task_workspace_creates_directory_under_storage_root():
    workspace = resolve_agent_task_workspace("task-plain-id")
    try:
        assert workspace.is_dir(), "workspace directory should be created"
        assert workspace.parent == agent_task_workspaces_root()
        assert workspace.parent.parent == settings.STORAGE_DIR
    finally:
        workspace.rmdir()


def test_resolve_agent_task_workspace_sanitizes_unsafe_characters():
    unsafe_task_id = "../weird id/with spaces"
    workspace = resolve_agent_task_workspace(unsafe_task_id)
    try:
        assert workspace.is_dir(), "sanitized workspace directory should be created"
        # Single sanitized segment directly under the workspaces root - no path traversal.
        assert workspace.parent == agent_task_workspaces_root()
        assert ".." not in workspace.parts
        assert "/" not in workspace.name
    finally:
        workspace.rmdir()


def test_resolve_agent_task_workspace_create_false_does_not_create():
    workspace = resolve_agent_task_workspace("task-not-created", create=False)
    assert not workspace.exists(), "workspace should not be created when create=False"


def test_workspace_folder_names_match_the_ones_the_desktop_client_asserts():
    # client/Tests/BasilClientTests/AgentTaskWorkspaceDirectoryTests.swift repeats the same naming rule and asserts these same names.
    from api.services.agent_processing.tools.direct_application_interactions.shared.agent_task_workspace import _sanitize_task_id

    assert _sanitize_task_id("3f2a9c1e-7b4d-4e0a-9c55-0d1f8a6b2e47") == "3f2a9c1e-7b4d-4e0a-9c55-0d1f8a6b2e47"
    assert _sanitize_task_id("../weird id/with spaces") == "___weird_id_with_spaces"
    assert _sanitize_task_id("  chain-1\n") == "chain-1"
    assert _sanitize_task_id("   ") == "unknown"
    assert _sanitize_task_id("") == "unknown"
    assert len(_sanitize_task_id("a" * 300)) == 128
