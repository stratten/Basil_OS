"""A reply written by a different model than the one the user selected must be stored, shown and prompted as that different model."""

from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.conversation.conversation_context_builder import model_display_name
from api.services.conversation.conversation_service import ConversationService
from api.services.model_usage_service import ModelSubstitution, _model_substitution

REQUESTED_MODEL_ID = "llama-3.3-70b-versatile"
ANSWERING_MODEL_ID = "claude-sonnet-5-5"
REASON = "Failed to load custom model: API key required for llama-3.3-70b-versatile but not available"


class _AnsweringModel:
    """A stand-in for the model the default chain picked after the selected one failed to load."""

    def __init__(self):
        self.model_name = ANSWERING_MODEL_ID
        self.prompts = []

    async def chat_completion(self, messages):
        self.prompts.append(messages)
        return {"content": "Answered by the default model", "metadata": {}}

    async def chat_completion_streaming(self, messages):
        self.prompts.append(messages)
        yield "Answered "
        yield "by the default model"


@pytest_asyncio.fixture
async def conversation_service(tmp_path):
    sqlite_service = SQLiteKnowledgeService(tmp_path / "conversation-substitution-tests.db")
    service = ConversationService(
        model_service=MagicMock(),
        development_mode=True,
        sqlite_knowledge_service=sqlite_service,
    )
    service._auto_title_conversation = AsyncMock()
    try:
        yield service
    finally:
        await service.shutdown_background_tasks()


def _select_model(service, model, substitution):
    """Mirror get_model_for_task: publish the substitution in the calling task's context, then return the model."""

    async def get_model_for_task(capabilities, explicit_model_id=None, **_kwargs):
        _model_substitution.set(substitution)
        return model

    service.model_usage_service.get_model_for_task = get_model_for_task


def _system_prompt(model):
    return next(message["content"] for message in model.prompts[-1] if message["role"] == "system")


async def _stored_assistant(service, conversation_id):
    conversation = await service.get_conversation(conversation_id)
    return [message for message in conversation.messages if message.role.value == "assistant"][-1]


@pytest.mark.asyncio
async def test_non_streaming_reply_is_stored_as_the_model_that_answered(conversation_service):
    conversation = await conversation_service.create_conversation()
    model = _AnsweringModel()
    _select_model(conversation_service, model, ModelSubstitution(REQUESTED_MODEL_ID, REASON))

    response = await conversation_service.send_message(conversation.id, "Hello", model_id=REQUESTED_MODEL_ID)

    assert response.message.model_id == ANSWERING_MODEL_ID
    assert response.metadata["model_substitution"] == {
        "requested_model_id": REQUESTED_MODEL_ID,
        "reason": REASON,
        "answered_model_id": ANSWERING_MODEL_ID,
    }
    stored = await _stored_assistant(conversation_service, conversation.id)
    assert stored.model_id == ANSWERING_MODEL_ID
    assert stored.metadata["model_substitution"]["requested_model_id"] == REQUESTED_MODEL_ID
    system_prompt = _system_prompt(model)
    assert REQUESTED_MODEL_ID not in system_prompt
    assert f'The language model writing this reply is "{model_display_name(ANSWERING_MODEL_ID)}"' in system_prompt


@pytest.mark.asyncio
async def test_streaming_reply_is_stored_and_announced_as_the_model_that_answered(conversation_service):
    conversation = await conversation_service.create_conversation()
    model = _AnsweringModel()
    _select_model(conversation_service, model, ModelSubstitution(REQUESTED_MODEL_ID, REASON))

    chunks = [
        chunk
        async for chunk in conversation_service.send_message_streaming(
            conversation.id,
            "Hello",
            model_id=REQUESTED_MODEL_ID,
        )
    ]

    final = chunks[-1]
    assert final["is_final"] is True
    assert final["metadata"]["model_substitution"] == {
        "requested_model_id": REQUESTED_MODEL_ID,
        "reason": REASON,
        "answered_model_id": ANSWERING_MODEL_ID,
    }
    stored = await _stored_assistant(conversation_service, conversation.id)
    assert stored.model_id == ANSWERING_MODEL_ID
    assert stored.content == "Answered by the default model"
    assert stored.metadata["model_substitution"]["reason"] == REASON
    assert REQUESTED_MODEL_ID not in _system_prompt(model)


@pytest.mark.asyncio
async def test_streaming_reply_keeps_the_selected_model_when_nothing_was_substituted(conversation_service):
    conversation = await conversation_service.create_conversation()
    model = _AnsweringModel()
    _select_model(conversation_service, model, None)

    chunks = [
        chunk
        async for chunk in conversation_service.send_message_streaming(
            conversation.id,
            "Hello",
            model_id=ANSWERING_MODEL_ID,
        )
    ]

    assert "model_substitution" not in chunks[-1]["metadata"]
    stored = await _stored_assistant(conversation_service, conversation.id)
    assert stored.model_id == ANSWERING_MODEL_ID
    assert "model_substitution" not in stored.metadata


@pytest.mark.asyncio
async def test_non_streaming_reply_keeps_the_selected_model_when_nothing_was_substituted(conversation_service):
    conversation = await conversation_service.create_conversation()
    model = _AnsweringModel()
    _select_model(conversation_service, model, None)

    response = await conversation_service.send_message(conversation.id, "Hello", model_id=ANSWERING_MODEL_ID)

    assert response.message.model_id == ANSWERING_MODEL_ID
    assert "model_substitution" not in response.metadata
