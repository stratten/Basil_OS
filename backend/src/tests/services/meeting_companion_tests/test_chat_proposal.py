import pytest

from api.core.models.reasoning.streaming_contract import StreamEvent, terminal_from_provider_reason
from api.services.meeting_companion.chat import ChatRequest, ChatResult, CompanionChatService, build_chat_prompt
from api.services.meeting_companion.chat_proposal import PROPOSE_MARKER, TrailerFilter, parse_proposal_trailer, proposal_rule
from api.services.meeting_companion.investigator.models import ProposedAction
from api.services.meeting_companion.models import CompanionTurn

TRAILER = '{"action": "agent_task", "title": "Second pricing catalog", "instruction": "Support a second pricing catalog for storage setup."}'


def make_request(**overrides):
    turn = CompanionTurn(id="t-00001", source_meeting_id="m", role="other", speaker="Zoom", start=10.0, end=13.0, text="We need a second pricing catalog")
    values = dict(
        user_text="Create a request for that",
        meeting_time=14.0,
        window_turns=[turn],
        conversation_state="",
        history=[],
        pack=None,
        has_roots=False,
        proposal_actions=("todo", "agent_task"),
    )
    values.update(overrides)
    return ChatRequest(**values)


class StreamingModel:
    def __init__(self, pieces):
        self.pieces = pieces

    async def stream_chat_completion(self, messages, budget=None):
        for piece in self.pieces:
            yield StreamEvent(text=piece)
        yield StreamEvent(terminal=terminal_from_provider_reason("end_turn"))


def make_service(model):
    async def provider(model_id):
        return model

    return CompanionChatService(model_provider=provider, budget_resolver=lambda m: None)


def test_prompt_offers_proposals_only_when_the_policy_allows_an_action():
    allowed = build_chat_prompt(make_request())
    assert "You are read-only" not in allowed
    assert PROPOSE_MARKER in allowed and '"todo" or "agent_task"' in allowed
    todo_only = build_chat_prompt(make_request(proposal_actions=("todo",)))
    assert '"todo"' in todo_only and "agent_task" not in todo_only
    for blocked in ((), ("assistant_session",)):
        prompt = build_chat_prompt(make_request(proposal_actions=blocked))
        assert "You are read-only" in prompt and PROPOSE_MARKER not in prompt
    assert proposal_rule(()) == ""


def test_trailer_filter_hides_the_marker_and_what_follows_even_when_split_across_pieces():
    shown = []
    trailer = TrailerFilter()
    for piece in ("I will propose that.\n", "<<PROPOSE", "_ACTION>>", '{"action": "todo"', ', "title": "t", "instruction": "i"}'):
        shown.append(trailer.feed(piece))
    shown.append(trailer.flush())
    assert "".join(shown) == "I will propose that.\n"
    assert trailer.seen is True and trailer.captured == '{"action": "todo", "title": "t", "instruction": "i"}'


def test_trailer_filter_releases_a_held_partial_marker_that_turns_out_to_be_text():
    trailer = TrailerFilter()
    assert trailer.feed("Use << for shifts and <<P") + trailer.feed("lain text.") + trailer.flush() == "Use << for shifts and <<Plain text."
    assert trailer.seen is False


def test_parse_accepts_only_a_valid_object_for_an_allowed_action():
    parsed = parse_proposal_trailer(TRAILER + "\n", ("todo", "agent_task"))
    assert parsed is not None and parsed.action == "agent_task" and parsed.title == "Second pricing catalog"
    assert parse_proposal_trailer(TRAILER, ("todo",)) is None
    for bad in ("", "not json", "[1, 2]", '{"action": "todo"}', '{"action": "email", "title": "t", "instruction": "i"}', '{"action": "todo", "title": "t", "instruction": "i", "extra": 1}'):
        assert parse_proposal_trailer(bad, ("todo", "agent_task")) is None


@pytest.mark.asyncio
async def test_stream_shows_the_answer_without_the_proposal_line_and_returns_the_proposal():
    shown = []

    async def on_delta(text):
        shown.append(text)

    model = StreamingModel(["I'll propose an Agent Task for that.\n", "<<PROPOSE_", "ACTION>>" + TRAILER[:30], TRAILER[30:]])
    result = await make_service(model).stream_answer(make_request(), on_delta)
    assert "".join(shown) == "I'll propose an Agent Task for that.\n"
    assert result.text == "I'll propose an Agent Task for that."
    assert result.proposal == ProposedAction(action="agent_task", title="Second pricing catalog", instruction="Support a second pricing catalog for storage setup.")
    assert result.error is None


@pytest.mark.asyncio
async def test_a_malformed_proposal_line_is_still_hidden_and_yields_no_proposal():
    async def on_delta(text):
        pass

    model = StreamingModel(["Here you go.\n", "<<PROPOSE_ACTION>>{not json"])
    result = await make_service(model).stream_answer(make_request(), on_delta)
    assert result.text == "Here you go." and result.proposal is None


@pytest.mark.asyncio
async def test_a_proposal_for_a_disallowed_action_is_dropped():
    async def on_delta(text):
        pass

    model = StreamingModel(["Done.\n", "<<PROPOSE_ACTION>>" + TRAILER])
    result = await make_service(model).stream_answer(make_request(proposal_actions=("todo",)), on_delta)
    assert result.proposal is None and result.text == "Done."


@pytest.mark.asyncio
async def test_a_plain_answer_has_no_proposal():
    async def on_delta(text):
        pass

    result = await make_service(StreamingModel(["Just an answer."])).stream_answer(make_request(), on_delta)
    assert result.proposal is None and result.text == "Just an answer."
    assert isinstance(result, ChatResult)


class ProposingChat:
    def __init__(self, proposal):
        self.proposal = proposal
        self.requests = []

    async def stream_answer(self, request, on_delta):
        self.requests.append(request)
        await on_delta("I propose an Agent Task.")
        return ChatResult(text="I propose an Agent Task.", proposal=self.proposal)


async def ask(make_session, proposal):
    chat = ProposingChat(proposal)
    harness = make_session(chat_service=chat)
    harness.add_member()
    await harness.session.start(run_loop=False)
    harness.say("We need a second pricing catalog for storage.", 1.0, 4.0)
    return harness, chat


@pytest.mark.asyncio
async def test_a_chat_proposal_becomes_one_review_card_after_the_answer_and_never_starts(make_session):
    proposal = ProposedAction(action="agent_task", title="Second pricing catalog", instruction="Support a second pricing catalog for storage setup.")
    harness, chat = await ask(make_session, proposal)
    harness.session.submit_chat("Create a request for that")
    await harness.session.wait_idle()
    assert "agent_task" in chat.requests[0].proposal_actions and "assistant_session" not in chat.requests[0].proposal_actions
    snapshot = harness.session.snapshot("mic1")
    cards = [item for item in snapshot.items if item.kind == "proposal"]
    assert len(cards) == 1
    assert cards[0].proposal.action == "agent_task" and cards[0].proposal.state == "proposed" and cards[0].proposal.authority == "review"
    assert cards[0].trigger == "chat" and cards[0].proposal.agent_task_id is None and cards[0].proposal.todo_id is None
    assert [message.text for message in snapshot.chat if message.role == "assistant"] == ["I propose an Agent Task."]


@pytest.mark.asyncio
async def test_a_repeated_chat_proposal_adds_no_second_card_and_the_reply_says_so(make_session):
    proposal = ProposedAction(action="agent_task", title="Second pricing catalog", instruction="Support a second pricing catalog for storage setup.")
    harness, _chat = await ask(make_session, proposal)
    harness.session.submit_chat("Create a request for that")
    await harness.session.wait_idle()
    harness.session.submit_chat("Create it again")
    await harness.session.wait_idle()
    snapshot = harness.session.snapshot("mic1")
    assert len([item for item in snapshot.items if item.kind == "proposal"]) == 1
    assert "could not add that as a proposal" in [message.text for message in snapshot.chat if message.role == "assistant"][-1]


@pytest.mark.asyncio
async def test_a_chat_answer_without_a_proposal_adds_no_card(make_session):
    harness, _chat = await ask(make_session, None)
    harness.session.submit_chat("What did they say?")
    await harness.session.wait_idle()
    assert [item for item in harness.session.snapshot("mic1").items if item.kind == "proposal"] == []
