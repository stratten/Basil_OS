"""Body schemas and size limits for substrate protocol v1 (Companion 2). Validation is structural: types, enums, bounds."""

from __future__ import annotations

from typing import Any, Callable, Dict, Iterable, Optional

from .canonical import CanonicalizationError, parse_timestamp

KIB = 1024

BODY_LIMITS: Dict[str, int] = {
    "manifest": 8 * KIB,
    "peer_card": 16 * KIB,
    "heartbeat": 1 * KIB,
    "executor_index": 256 * KIB,
    "task_state": 256 * KIB,
    "turn_page": 256 * KIB,
    "command": 16 * KIB,
    "receipt": 4 * KIB,
    "meeting_bundle": 64 * KIB,
    "pairing_offer": 2 * KIB,
    "key_grant": 2 * KIB,
}
ENVELOPE_OVERHEAD_BYTES = 4 * KIB
IMMUTABLE_DOC_TYPES = frozenset({"manifest", "turn_page", "command", "receipt", "meeting_bundle"})

ROLES = frozenset({"executor", "controller", "capture"})
PLATFORMS = frozenset({"macos", "windows", "linux", "ios", "android", "web", "cloud"})
WAITING_KINDS = frozenset({"approval", "clarification", "command_input", "checklist_decision", "provider_interaction"})
RISKS = frozenset({"low", "medium", "high", "unknown"})
COMMAND_TYPES = frozenset(
    {
        "start_task",
        "follow_up",
        "approve",
        "deny",
        "answer_clarification",
        "answer_command_input",
        "answer_provider_interaction",
        "submit_checklist_decisions",
        "send_note",
        "pause",
        "resume",
        "cancel",
        "retry",
        "pair",
    }
)
RECEIPT_STATUSES = frozenset({"applied", "rejected", "expired"})
REASON_CODES = frozenset(
    {
        "bad_signature",
        "unknown_peer",
        "revoked_peer",
        "role_not_allowed",
        "command_not_allowed",
        "policy_denied",
        "expired",
        "stale_revision",
        "action_hash_mismatch",
        "item_not_found",
        "item_already_resolved",
        "task_not_found",
        "task_terminal",
        "invalid_args",
        "protocol_unsupported",
        "internal_error",
    }
)
MEETING_FILE_KINDS = frozenset({"metadata", "transcript", "audio", "analysis", "other"})
ENCRYPTION_MODES = frozenset({"none", "aes-256-gcm"})
TRUST_LEVELS = frozenset({"confirm", "folder_access"})
FIELD_KINDS = frozenset({"text", "choice"})
MAX_OPTIONS = 25
MAX_FIELDS = 20
MAX_CHOICES = 25
MAX_INDEX_TASKS = 500
MAX_CHECKLIST_ITEMS = 50
MAX_LINKS = 20
MAX_ARTIFACTS = 50
MAX_RECENT_TURNS = 30
MAX_TURNS_PER_PAGE = 50


class SchemaError(ValueError):
    """The body does not match its document type."""


def _fail(message: str) -> None:
    raise SchemaError(message)


def _obj(value: Any, name: str) -> Dict[str, Any]:
    if not isinstance(value, dict):
        _fail(f"{name} must be an object")
    return value


def _str(body: Dict[str, Any], key: str, *, max_len: int = 4096, allow_empty: bool = False, nullable: bool = False) -> Optional[str]:
    value = body.get(key)
    if value is None and nullable:
        return None
    if not isinstance(value, str):
        _fail(f"{key} must be a string")
    if not allow_empty and not value:
        _fail(f"{key} must not be empty")
    if len(value) > max_len:
        _fail(f"{key} is too long")
    return value


def _int(body: Dict[str, Any], key: str, *, minimum: int = 0, nullable: bool = False) -> Optional[int]:
    value = body.get(key)
    if value is None and nullable:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(f"{key} must be an integer")
    if value < minimum:
        _fail(f"{key} is below the minimum")
    return value


def _bool(body: Dict[str, Any], key: str) -> bool:
    value = body.get(key)
    if not isinstance(value, bool):
        _fail(f"{key} must be a boolean")
    return value


def _list(body: Dict[str, Any], key: str, *, max_items: int) -> list:
    value = body.get(key)
    if not isinstance(value, list):
        _fail(f"{key} must be an array")
    if len(value) > max_items:
        _fail(f"{key} has too many items")
    return value


def _enum(body: Dict[str, Any], key: str, allowed: Iterable[str], *, nullable: bool = False) -> Optional[str]:
    value = body.get(key)
    if value is None and nullable:
        return None
    if not isinstance(value, str) or value not in allowed:
        _fail(f"{key} has an unsupported value")
    return value


def _timestamp(body: Dict[str, Any], key: str, *, nullable: bool = False) -> Optional[str]:
    value = body.get(key)
    if value is None and nullable:
        return None
    try:
        parse_timestamp(value)
    except CanonicalizationError as exc:
        raise SchemaError(f"{key} is not a protocol timestamp") from exc
    return value


def _roles(body: Dict[str, Any], key: str) -> None:
    roles = _list(body, key, max_items=3)
    if not roles or any(not isinstance(role, str) or role not in ROLES for role in roles) or len(set(roles)) != len(roles):
        _fail(f"{key} must be a non-empty set of known roles")


def _manifest(body: Dict[str, Any]) -> None:
    _str(body, "substrate_id", max_len=64)
    _timestamp(body, "created_at")
    _str(body, "created_by_peer_id", max_len=64)
    if _int(body, "min_protocol", minimum=1) > _int(body, "max_protocol", minimum=1):
        _fail("min_protocol is above max_protocol")
    _enum(body, "encryption", ENCRYPTION_MODES)


def _peer_card(body: Dict[str, Any]) -> None:
    _str(body, "peer_id", max_len=64)
    _str(body, "display_name", max_len=200)
    _enum(body, "platform", PLATFORMS)
    _roles(body, "roles")
    capabilities = _obj(body.get("capabilities"), "capabilities")
    _str(capabilities, "os_version", max_len=100, allow_empty=True)
    _str(capabilities, "app_version", max_len=100, allow_empty=True)
    versions = _list(capabilities, "protocol_versions", max_items=16)
    if not versions or any(isinstance(v, bool) or not isinstance(v, int) or v < 1 for v in versions):
        _fail("protocol_versions must be positive integers")
    _list(capabilities, "tools", max_items=200)
    _list(capabilities, "local_models", max_items=200)
    _bool(capabilities, "can_run_shell")
    _str(body, "sign_public_key_b64", max_len=64)
    _str(body, "agree_public_key_b64", max_len=64, nullable=True)


def _heartbeat(body: Dict[str, Any]) -> None:
    _str(body, "peer_id", max_len=64)
    _timestamp(body, "alive_at")
    _str(body, "app_version", max_len=100, allow_empty=True)


def _executor_index(body: Dict[str, Any]) -> None:
    _str(body, "executor_peer_id", max_len=64)
    for entry in _list(body, "tasks", max_items=MAX_INDEX_TASKS):
        entry = _obj(entry, "tasks[]")
        _str(entry, "task_id", max_len=128)
        _str(entry, "title", max_len=500, allow_empty=True)
        _str(entry, "status", max_len=64)
        _timestamp(entry, "updated_at")
        _int(entry, "waiting_count")
        _list(entry, "waiting_kinds", max_items=len(WAITING_KINDS))
        _str(entry, "origin_platform", max_len=32, allow_empty=True)
        _int(entry, "state_revision")
    _bool(body, "truncated")


def _waiting_item(item: Any) -> None:
    item = _obj(item, "waiting[]")
    _str(item, "item_id", max_len=128)
    _enum(item, "kind", WAITING_KINDS)
    _str(item, "summary", max_len=2000, allow_empty=True)
    _str(item, "detail", max_len=16000, allow_empty=True)
    _enum(item, "risk", RISKS)
    _str(item, "action_hash", max_len=64, allow_empty=True)
    _int(item, "expected_revision")
    _timestamp(item, "created_at")
    _timestamp(item, "expires_at", nullable=True)
    kind = item["kind"]
    if "options" in item:
        if kind != "checklist_decision":
            _fail("options are only allowed on checklist decisions")
        for option in _list(item, "options", max_items=MAX_OPTIONS):
            option = _obj(option, "options[]")
            _str(option, "value", max_len=200)
            _str(option, "label", max_len=200, allow_empty=True)
    if "fields" in item:
        if kind != "provider_interaction":
            _fail("fields are only allowed on provider interactions")
        for field in _list(item, "fields", max_items=MAX_FIELDS):
            field = _obj(field, "fields[]")
            _str(field, "name", max_len=128)
            _str(field, "label", max_len=200, allow_empty=True)
            _bool(field, "required")
            field_kind = _enum(field, "kind", FIELD_KINDS)
            choices = _list(field, "choices", max_items=MAX_CHOICES)
            if field_kind == "text" and choices:
                _fail("a text field has no choices")
            if field_kind == "choice" and not choices:
                _fail("a choice field needs choices")
            for choice in choices:
                if not isinstance(choice, str) or not choice or len(choice) > 200:
                    _fail("choices must be non-empty strings of at most 200 characters")


def _task_state(body: Dict[str, Any]) -> None:
    task = _obj(body.get("task"), "task")
    for key in ("task_id", "root_task_id", "status", "owner_peer_id", "origin_peer_id"):
        _str(task, key, max_len=128)
    _str(task, "title", max_len=500, allow_empty=True)
    _str(task, "origin_platform", max_len=32, allow_empty=True)
    _timestamp(task, "created_at")
    _timestamp(task, "updated_at")
    for item in _list(body, "waiting", max_items=100):
        _waiting_item(item)
    turns = _obj(body.get("turns"), "turns")
    _int(turns, "total")
    _int(turns, "older_pages")
    for turn in _list(turns, "recent", max_items=MAX_RECENT_TURNS):
        turn = _obj(turn, "turns.recent[]")
        _str(turn, "turn_id", max_len=128)
        _str(turn, "role", max_len=32)
        _str(turn, "text", max_len=16000, allow_empty=True)
        _timestamp(turn, "at")
    checklist = _obj(body.get("checklist"), "checklist")
    _int(checklist, "open_count")
    for item in _list(checklist, "items", max_items=MAX_CHECKLIST_ITEMS):
        item = _obj(item, "checklist.items[]")
        _str(item, "item_id", max_len=128)
        _str(item, "title", max_len=500, allow_empty=True)
        _str(item, "status", max_len=64)
    for link in _list(body, "links", max_items=MAX_LINKS):
        link = _obj(link, "links[]")
        _str(link, "entity_kind", max_len=64)
        _str(link, "display_name", max_len=200, allow_empty=True)
        _str(link, "canonical_ref", max_len=500, allow_empty=True)
    result = _obj(body.get("result"), "result")
    _str(result, "summary", max_len=16000, nullable=True, allow_empty=True)
    for artifact in _list(result, "artifacts", max_items=MAX_ARTIFACTS):
        artifact = _obj(artifact, "result.artifacts[]")
        _str(artifact, "artifact_id", max_len=128)
        _str(artifact, "name", max_len=256, allow_empty=True)
        _str(artifact, "kind", max_len=64, allow_empty=True)
        _int(artifact, "size_bytes")
    controls = _obj(body.get("controls"), "controls")
    for key in ("can_pause", "can_resume", "can_cancel", "can_send_note", "can_retry", "can_answer"):
        _bool(controls, key)


def _turn_page(body: Dict[str, Any]) -> None:
    _str(body, "task_id", max_len=128)
    _int(body, "page")
    for turn in _list(body, "turns", max_items=MAX_TURNS_PER_PAGE):
        turn = _obj(turn, "turns[]")
        _str(turn, "turn_id", max_len=128)
        _str(turn, "role", max_len=32)
        _str(turn, "text", max_len=16000, allow_empty=True)
        _timestamp(turn, "at")


def _command(body: Dict[str, Any]) -> None:
    _str(body, "cmd_id", max_len=64)
    _enum(body, "type", COMMAND_TYPES)
    _str(body, "executor_peer_id", max_len=64)
    _str(body, "issuer_peer_id", max_len=64)
    _str(body, "task_id", max_len=128, nullable=True)
    issued = _timestamp(body, "issued_at")
    expires = _timestamp(body, "expires_at")
    if (parse_timestamp(expires) - parse_timestamp(issued)).total_seconds() > 7 * 24 * 3600:
        _fail("expires_at is more than 7 days after issued_at")
    if parse_timestamp(expires) <= parse_timestamp(issued):
        _fail("expires_at is not after issued_at")
    _obj(body.get("args"), "args")
    binds = _obj(body.get("binds"), "binds")
    _str(binds, "item_id", max_len=128, nullable=True)
    _str(binds, "action_hash", max_len=64, nullable=True)
    _int(binds, "state_revision", nullable=True)
    if body["type"] == "pair":
        args = body["args"]
        nonce = _str(args, "nonce", max_len=128)
        if len(nonce) < 16:
            _fail("nonce is too short")
        _str(args, "proof", max_len=128)
        _str(args, "code_mac", max_len=64, nullable=True)
        _str(args, "agree_public_key_b64", max_len=64, nullable=True)


def _receipt(body: Dict[str, Any]) -> None:
    _str(body, "cmd_id", max_len=64)
    _str(body, "issuer_peer_id", max_len=64)
    _enum(body, "status", RECEIPT_STATUSES)
    reason = _enum(body, "reason_code", REASON_CODES, nullable=True)
    if (body["status"] == "applied") != (reason is None):
        _fail("reason_code must be null exactly when the status is applied")
    _str(body, "message", max_len=500, allow_empty=True)
    _obj(body.get("result"), "result")
    _timestamp(body, "applied_at")


def _meeting_bundle(body: Dict[str, Any]) -> None:
    _str(body, "meeting_id", max_len=128)
    _str(body, "origin_peer_id", max_len=64)
    _enum(body, "origin_platform", PLATFORMS)
    _str(body, "name", max_len=500, allow_empty=True)
    _timestamp(body, "started_at")
    _timestamp(body, "ended_at", nullable=True)
    _int(body, "duration_ms")
    for entry in _list(body, "files", max_items=100):
        entry = _obj(entry, "files[]")
        name = _str(entry, "name", max_len=128)
        if ".." in name or "/" in name or "\\" in name:
            _fail("file name is not a plain name")
        _enum(entry, "kind", MEETING_FILE_KINDS)
        _int(entry, "size_bytes")
        digest = _str(entry, "sha256", max_len=64)
        if len(digest) != 64 or any(ch not in "0123456789abcdef" for ch in digest):
            _fail("sha256 must be 64 lowercase hex characters")
    _bool(body, "has_audio")


def _pairing_offer(body: Dict[str, Any]) -> None:
    _str(body, "executor_peer_id", max_len=64)
    _str(body, "executor_sign_public_key_b64", max_len=64)
    _str(body, "agree_public_key_b64", max_len=64, nullable=True)
    nonce = _str(body, "nonce", max_len=128)
    if len(nonce) < 16:
        _fail("nonce is too short")
    _timestamp(body, "expires_at")
    _enum(body, "trust_level", TRUST_LEVELS)
    _str(body, "display_name", max_len=200)
    _str(body, "substrate_id", max_len=64)


def _key_grant(body: Dict[str, Any]) -> None:
    _str(body, "writer_peer_id", max_len=64)
    _str(body, "recipient_peer_id", max_len=64)
    _str(body, "key_id", max_len=64)
    _str(body, "ephemeral_public_key_b64", max_len=64)
    _str(body, "nonce_b64", max_len=32)
    _str(body, "wrapped_key_b64", max_len=128)


_VALIDATORS: Dict[str, Callable[[Dict[str, Any]], None]] = {
    "manifest": _manifest,
    "peer_card": _peer_card,
    "heartbeat": _heartbeat,
    "executor_index": _executor_index,
    "task_state": _task_state,
    "turn_page": _turn_page,
    "command": _command,
    "receipt": _receipt,
    "meeting_bundle": _meeting_bundle,
    "pairing_offer": _pairing_offer,
    "key_grant": _key_grant,
}


def validate_body(doc_type: str, body: Any) -> None:
    """Raises SchemaError when the body is not valid for the document type. Unknown extra fields are allowed."""
    validator = _VALIDATORS.get(doc_type)
    if validator is None:
        _fail(f"unsupported document type {doc_type}")
    validator(_obj(body, "body"))


def cross_check_writer(doc_type: str, doc_id: str, writer_peer_id: str, body: Dict[str, Any]) -> None:
    """The body fields that name a writer, a document id or a path component must agree with the envelope."""
    if doc_type == "manifest" and body["created_by_peer_id"] != writer_peer_id:
        _fail("manifest creator differs from the writer")
    if doc_type in ("peer_card", "heartbeat") and body["peer_id"] != writer_peer_id:
        _fail("body peer_id differs from the writer")
    if doc_type == "executor_index" and body["executor_peer_id"] != writer_peer_id:
        _fail("index executor differs from the writer")
    if doc_type == "task_state":
        if body["task"]["owner_peer_id"] != writer_peer_id:
            _fail("task owner differs from the writer")
        if body["task"]["task_id"] != doc_id:
            _fail("task_id differs from doc_id")
    if doc_type == "turn_page" and f"{body['task_id']}:{body['page']:04d}" != doc_id:
        _fail("turn page identity differs from doc_id")
    if doc_type == "command":
        if body["issuer_peer_id"] != writer_peer_id:
            _fail("command issuer differs from the writer")
        if body["cmd_id"] != doc_id:
            _fail("cmd_id differs from doc_id")
    if doc_type == "receipt":
        if body["cmd_id"] != doc_id:
            _fail("receipt cmd_id differs from doc_id")
    if doc_type == "pairing_offer" and (body["executor_peer_id"] != writer_peer_id or doc_id != writer_peer_id):
        _fail("pairing offer executor differs from the writer")
    if doc_type == "key_grant":
        if body["writer_peer_id"] != writer_peer_id:
            _fail("key grant writer differs from the envelope writer")
        if body["recipient_peer_id"] != doc_id:
            _fail("key grant recipient differs from doc_id")
    if doc_type == "meeting_bundle":
        if body["origin_peer_id"] != writer_peer_id:
            _fail("meeting origin differs from the writer")
        if body["meeting_id"] != doc_id:
            _fail("meeting_id differs from doc_id")
