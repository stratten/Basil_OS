from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from api.services.conversation import conversation_context_window as window
from api.services.conversation.conversation_models import Message, MessageRole
from api.services.conversation.conversation_only_notice import (
    CONVERSATION_ONLY_INSTRUCTION,
    CONVERSATION_ONLY_LABEL,
    newest_turn_is_conversation_only,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[5]


def _user(content, **metadata):
    return Message(id=f"u-{content}", content=content, role=MessageRole.USER, metadata=metadata)


def _assistant(content):
    return Message(id=f"a-{content}", content=content, role=MessageRole.ASSISTANT)


def _fit(messages):
    with patch.object(window, "conversation_input_budget_tokens", return_value=None):
        return window.build_fitted_conversation_messages(
            messages,
            llm_model=SimpleNamespace(model_name="m"),
            requested_model_id=None,
            conversation_metadata={},
        )


def test_the_checkbox_label_matches_the_web_composer():
    composer = REPOSITORY_ROOT / "web-components/BasilBoard/src/capabilities/conversation/ConversationComposer.tsx"
    assert composer.exists()
    assert f"<span>{CONVERSATION_ONLY_LABEL}</span>" in composer.read_text(encoding="utf-8")


def test_notice_is_added_when_the_newest_message_was_sent_conversation_only():
    fitted = _fit([_user("Find me today's news", delegation_opt_out=True)])
    assert fitted[0]["role"] == "system"
    assert fitted[0]["content"].endswith(CONVERSATION_ONLY_INSTRUCTION)
    assert fitted[-1]["content"] == "Find me today's news"


def test_notice_names_the_checkbox_the_user_can_untick():
    assert f'"{CONVERSATION_ONLY_LABEL}"' in CONVERSATION_ONLY_INSTRUCTION
    assert "Paprika" in CONVERSATION_ONLY_INSTRUCTION


def test_notice_is_absent_when_delegation_is_allowed_or_unrecorded():
    assert CONVERSATION_ONLY_INSTRUCTION not in _fit([_user("hi", delegation_opt_out=False)])[0]["content"]
    assert CONVERSATION_ONLY_INSTRUCTION not in _fit([_user("hi")])[0]["content"]
    assert CONVERSATION_ONLY_INSTRUCTION not in _fit([_user("hi", delegation_opt_out="true")])[0]["content"]


def test_only_the_newest_user_message_decides():
    earlier_only = [_user("one", delegation_opt_out=True), _assistant("reply"), _user("two", delegation_opt_out=False)]
    assert not newest_turn_is_conversation_only(earlier_only)
    assert CONVERSATION_ONLY_INSTRUCTION not in _fit(earlier_only)[0]["content"]
    switched_on = [_user("one", delegation_opt_out=False), _assistant("reply"), _user("two", delegation_opt_out=True)]
    assert newest_turn_is_conversation_only(switched_on)
    assert CONVERSATION_ONLY_INSTRUCTION in _fit(switched_on)[0]["content"]


def test_no_user_message_means_no_notice():
    assert not newest_turn_is_conversation_only([])
    assert not newest_turn_is_conversation_only([_assistant("reply")])
