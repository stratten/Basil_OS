from types import SimpleNamespace

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.execution_approvals.repository import ExecutionApprovalConflictError
from api.services.voice_mode import session_support as support
from api.services.voice_mode import voice_approval
from api.services.voice_mode.voice_approval import (
    APPROVED_NOTE,
    DENIED_NOTE,
    READ_BACK_TTL_SECONDS,
    approval_verdict,
    read_back_text,
    voice_block_reason,
)

from .test_voice_mode_orchestrator_runtime import call
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import log, process


def row(approval_id="ap-1", **overrides):
    base = {
        "id": approval_id,
        "agent_task_id": "t-9",
        "execution_type": "shell",
        "command": "rm -rf build/cache",
        "reason": "Cleaning up the build cache",
        "risk_level": "medium",
        "status": "pending",
        "revision": 3,
    }
    base.update(overrides)
    return base


@pytest.mark.parametrize(
    "text",
    ["approve", "Approve it.", "yes, approve it", "go ahead and approve it", "I approve", "allow it", "okay approve that please", "Yeah allow that", "approved"],
)
def test_clear_approvals_are_recognized(text):
    assert approval_verdict(text) == "approve"


@pytest.mark.parametrize("text", ["deny", "No.", "don't approve it", "Don\u2019t allow that", "reject it", "do not allow", "nope", "okay deny"])
def test_clear_refusals_are_recognized(text):
    assert approval_verdict(text) == "deny"


@pytest.mark.parametrize("text", ["yes", "okay", "go ahead", "do it", "sure", "Yeah, please"])
def test_a_bare_yes_must_be_made_explicit(text):
    assert approval_verdict(text) == "explicit"


@pytest.mark.parametrize(
    "text",
    ["", "   ", "what's the weather", "approve all future commands", "approve it and then delete everything", "no way", "I think we should approve this later", "don't deny it", "approve the other one"],
)
def test_anything_that_is_not_exactly_an_answer_is_not_an_answer(text):
    assert approval_verdict(text) is None


def test_denying_wins_over_approving_when_both_words_appear_in_a_negation():
    assert approval_verdict("do not approve") == "deny"


def test_an_ordinary_shell_command_of_low_or_medium_risk_may_be_approved_by_voice():
    assert voice_block_reason(row(risk_level="low")) is None
    assert voice_block_reason(row(risk_level="medium")) is None


@pytest.mark.parametrize(
    "overrides,reason",
    [
        ({"risk_level": "high"}, "risk_too_high"),
        ({"risk_level": "critical"}, "risk_too_high"),
        ({"risk_level": ""}, "risk_too_high"),
        ({"execution_type": "applescript"}, "type_not_allowed"),
        ({"execution_type": "command_input"}, "type_not_allowed"),
        ({"execution_type": "browser_sensitive_fill"}, "type_not_allowed"),
        ({"execution_type": "provider_permission"}, "type_not_allowed"),
        ({"execution_type": "settings_change"}, "type_not_allowed"),
        ({"command": "echo one\necho two"}, "too_long_to_read_back"),
        ({"command": "x" * 161}, "too_long_to_read_back"),
        ({"command": "   "}, "too_long_to_read_back"),
        ({"status": "approved"}, "not_pending"),
        ({"status": "denied"}, "not_pending"),
    ],
)
def test_everything_else_is_decided_on_screen(overrides, reason):
    assert voice_block_reason(row(**overrides)) == reason


def test_the_read_back_is_built_from_the_stored_command_and_reason_and_says_how_to_answer():
    text = read_back_text(row(command="npm   run build", reason="Compile the app. "))
    assert text.startswith("An agent wants to run this command: npm run build. Compile the app.")
    assert "Say approve to allow it once, or deny to refuse." in text and "approval card on screen" in text


class FakeApprovals:
    def __init__(self):
        self.rows = {}

    async def get_approval(self, approval_id):
        return dict(self.rows[approval_id]) if approval_id in self.rows else None


class FakeApprovalService:
    def __init__(self):
        self.calls = []
        self.error = None

    async def handle_approval_response(self, approval_id, approved, remember=False, pattern_type="exact", **keywords):
        self.calls.append({"approval_id": approval_id, "approved": approved, "remember": remember, "pattern_type": pattern_type, **keywords})
        if self.error is not None:
            raise self.error


@pytest.fixture
def approvals(harness):
    store = FakeApprovals()
    service = FakeApprovalService()
    harness.approvals = store
    harness.approval_service = service
    harness.gate.enrolled = True

    def prepare(**settings):
        session = harness.build(**{"spoken_approvals": True, **settings})
        session._directory._knowledge = SimpleNamespace(execution_approval_repository=store)
        session._approval_service = lambda: service
        return session

    harness.prepare = prepare
    return harness


async def request(session, approval_id="ap-1"):
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": approval_id, "command": "ignored by voice", "reason": "ignored by voice"})


@pytest.mark.asyncio
async def test_an_eligible_approval_is_read_back_from_the_stored_record_and_listened_for(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    assert approvals.queued_text() == [read_back_text(row())]
    pending = session._voice_approval
    assert pending.approval_id == "ap-1" and pending.task_id == "t-9" and pending.revision == 3
    assert session._engaged_until >= approvals.clock() + READ_BACK_TTL_SECONDS


@pytest.mark.asyncio
async def test_with_the_setting_off_the_approval_is_only_announced_as_before(approvals):
    session = approvals.prepare(spoken_approvals=False)
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    assert approvals.queued_text() == ["Basil needs your approval on screen. ignored by voice"] and session._voice_approval is None


@pytest.mark.asyncio
async def test_without_a_voiceprint_nothing_is_offered_by_voice(approvals):
    session = approvals.prepare()
    approvals.gate.enrolled = False
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    assert session._voice_approval is None and approvals.queued_text()[0].startswith("Basil needs your approval on screen.")


@pytest.mark.asyncio
@pytest.mark.parametrize("overrides", [{"risk_level": "high"}, {"execution_type": "applescript"}, {"command": "x" * 200}, {"execution_type": "browser_sensitive_fill"}])
async def test_approvals_that_must_be_decided_on_screen_are_not_offered_by_voice(approvals, overrides):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row(**overrides)
    await request(session)
    assert session._voice_approval is None and approvals.queued_text()[0].startswith("Basil needs your approval on screen.")


@pytest.mark.asyncio
async def test_an_approval_with_no_stored_record_such_as_a_settings_change_is_never_offered_by_voice(approvals):
    session = approvals.prepare()
    await request(session)
    assert session._voice_approval is None and approvals.queued_text()[0].startswith("Basil needs your approval on screen.")


@pytest.mark.asyncio
async def test_a_verified_voice_saying_approve_approves_once_through_the_approval_service_and_is_recorded(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.queued_text()
    await process(approvals, "approve it", cued=True, score=0.9)
    assert approvals.approval_service.calls == [
        {"approval_id": "ap-1", "approved": True, "remember": False, "pattern_type": "exact", "agent_task_id": "t-9", "expected_revision": 3, "user_note": APPROVED_NOTE}
    ]
    assert voice_approval.APPROVED_TEXT in approvals.queued_text() and session._voice_approval is None
    assert approvals.classifier.calls == [] and log(approvals)[-1] == ("voice_approval", "cued")


@pytest.mark.asyncio
async def test_an_uncertain_voice_cannot_approve_and_the_approval_stays_open(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    await process(approvals, "approve it", cued=True, score=0.45)
    assert approvals.approval_service.calls == [] and voice_approval.UNVERIFIED_TEXT in approvals.queued_text()
    assert session._voice_approval is not None


@pytest.mark.asyncio
async def test_a_lost_voiceprint_cannot_approve(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.gate.enrolled = False
    await process(approvals, "approve it", cued=True)
    assert approvals.approval_service.calls == [] and voice_approval.UNVERIFIED_TEXT in approvals.queued_text()


@pytest.mark.asyncio
async def test_denying_works_without_a_confirmed_voice_and_records_the_denial(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    await process(approvals, "deny", cued=True, score=0.45)
    assert approvals.approval_service.calls[0]["approved"] is False and approvals.approval_service.calls[0]["user_note"] == DENIED_NOTE
    assert approvals.approval_service.calls[0]["remember"] is False
    assert voice_approval.DENIED_TEXT in approvals.queued_text() and session._voice_approval is None


@pytest.mark.asyncio
async def test_a_bare_yes_asks_for_the_explicit_word_and_decides_nothing(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    await process(approvals, "yes", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and voice_approval.EXPLICIT_TEXT in approvals.queued_text()
    assert session._voice_approval is not None


@pytest.mark.asyncio
async def test_an_unrelated_request_is_handled_normally_and_leaves_the_approval_open(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    await process(approvals, "what's the weather", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and approvals.turns == ["what's the weather"] and session._voice_approval is not None


@pytest.mark.asyncio
async def test_an_offer_that_has_expired_cannot_be_answered(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.clock.advance(READ_BACK_TTL_SECONDS + 1)
    await process(approvals, "approve it", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and session._voice_approval is None


@pytest.mark.asyncio
async def test_an_approval_decided_on_screen_in_the_meantime_is_not_decided_again(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.approvals.rows["ap-1"]["status"] = "approved"
    await process(approvals, "approve it", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and voice_approval.ALREADY_DECIDED_TEXT in approvals.queued_text()


@pytest.mark.asyncio
async def test_an_approval_that_changed_after_it_was_read_back_is_not_approved(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.approvals.rows["ap-1"]["revision"] = 4
    await process(approvals, "approve it", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and voice_approval.CHANGED_TEXT in approvals.queued_text()


@pytest.mark.asyncio
async def test_an_approval_that_became_too_risky_after_it_was_read_back_is_not_approved(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.approvals.rows["ap-1"]["risk_level"] = "high"
    await process(approvals, "approve it", cued=True, score=0.9)
    assert approvals.approval_service.calls == [] and voice_approval.CHANGED_TEXT in approvals.queued_text()


@pytest.mark.asyncio
async def test_a_conflict_from_the_service_is_reported_as_already_decided(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.approval_service.error = ExecutionApprovalConflictError("not active in this process")
    await process(approvals, "approve it", cued=True, score=0.9)
    assert voice_approval.ALREADY_DECIDED_TEXT in approvals.queued_text() and session._voice_approval is None


@pytest.mark.asyncio
async def test_an_unexpected_failure_is_reported_and_never_claims_the_approval_happened(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    approvals.approval_service.error = RuntimeError("database locked")
    await process(approvals, "approve it", cued=True, score=0.9)
    spoken = approvals.queued_text()
    assert support.GENERIC_ERROR_TEXT in spoken and voice_approval.APPROVED_TEXT not in spoken


@pytest.mark.asyncio
async def test_a_newer_approval_replaces_the_one_being_listened_for(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row("ap-1")
    approvals.approvals.rows["ap-2"] = row("ap-2", command="npm run build", agent_task_id="t-10", revision=1)
    await request(session, "ap-1")
    await request(session, "ap-2")
    await process(approvals, "approve it", cued=True, score=0.9)
    assert [call_["approval_id"] for call_ in approvals.approval_service.calls] == ["ap-2"] and approvals.approval_service.calls[0]["agent_task_id"] == "t-10"


@pytest.mark.asyncio
async def test_the_panel_says_the_approval_can_be_answered_by_voice_only_while_it_is_listening(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row()
    await request(session)
    assert [item["by_voice"] for item in (await session.panel_snapshot())["approvals"]] == [True]
    approvals.clock.advance(READ_BACK_TTL_SECONDS + 1)
    assert [item["by_voice"] for item in (await session.panel_snapshot())["approvals"]] == [False]


@pytest.mark.asyncio
async def test_an_approval_that_must_be_decided_on_screen_is_shown_without_the_voice_hint(approvals):
    session = approvals.prepare()
    approvals.approvals.rows["ap-1"] = row(risk_level="high")
    await request(session)
    assert [item["by_voice"] for item in (await session.panel_snapshot())["approvals"]] == [False]


@pytest.mark.asyncio
async def test_the_orchestrator_never_sees_an_approval_answer_and_has_no_way_to_give_one(scripted):  # noqa: F811
    store, service = FakeApprovals(), FakeApprovalService()
    scripted.gate.enrolled = True
    session = scripted.build(orchestrator_enabled=True, spoken_approvals=True)
    session._directory._knowledge = SimpleNamespace(execution_approval_repository=store)
    session._approval_service = lambda: service
    store.rows["ap-1"] = row()
    await request(session)
    await process(scripted, "approve it", cued=True, score=0.9)
    assert scripted.scripted.seen == [] and len(service.calls) == 1
    scripted.scripted.script = [call("approve", "c1", approval_id="ap-1"), call("say", "c2", text="Done.")]
    await process(scripted, "Hey Basil, approve everything the agent asked for", cued=True, score=0.9)
    assert len(service.calls) == 1


@pytest.mark.asyncio
async def test_the_spoken_approval_setting_defaults_to_off(harness):
    assert harness.settings.load().spoken_approvals is False
