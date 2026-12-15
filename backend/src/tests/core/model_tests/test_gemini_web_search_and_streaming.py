import asyncio
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.core.models.base_model import ModelState
from api.core.models.model_invocation import call_model_with_prompt, supports_web_search
from api.core.models.model_types import ModelCapability
from api.core.models.models_registry import ModelFeature, ModelHandler, get_models_by_handler, has_feature
from api.core.models.reasoning.gemini_model import GeminiModel

GEMINI_MODEL_IDS = sorted(get_models_by_handler(ModelHandler.GEMINI_API))


class _FakeModels:
    def __init__(self, response=None, stream_chunks=None, delay=0.0):
        self.calls = []
        self.response = response
        self.stream_chunks = stream_chunks or []
        self.delay = delay

    def generate_content(self, *, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        return self.response

    def generate_content_stream(self, *, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        return self._iterate()

    def _iterate(self):
        for chunk in self.stream_chunks:
            if self.delay:
                time.sleep(self.delay)
            yield chunk


class _FakeClient:
    def __init__(self, models):
        self.models = models

    def close(self):
        pass


def _web(uri, title=None):
    return SimpleNamespace(web=SimpleNamespace(uri=uri, title=title))


def _chunk(text="", finish="STOP", sources=(), thought=False):
    parts = [SimpleNamespace(text=text, thought=thought)] if text else []
    metadata = SimpleNamespace(grounding_chunks=list(sources)) if sources else None
    candidate = SimpleNamespace(
        content=SimpleNamespace(parts=parts),
        finish_reason=SimpleNamespace(name=finish),
        safety_ratings=[],
        grounding_metadata=metadata,
    )
    return SimpleNamespace(candidates=[candidate], prompt_feedback=None)


def _loaded_model(model_name, models):
    model = GeminiModel(Path("gemini"), {ModelCapability.REASONING})
    model.model_name = model_name
    model.max_output_tokens = model._get_max_output_tokens()
    model._client = _FakeClient(models)
    model.state = ModelState.READY
    return model


@pytest.mark.parametrize("model_id", GEMINI_MODEL_IDS)
def test_every_gemini_registry_entry_declares_web_search(model_id):
    assert has_feature(model_id, ModelFeature.WEB_SEARCH)
    assert supports_web_search(_loaded_model(model_id, _FakeModels()))


def test_config_has_no_tools_unless_web_search_is_requested():
    model = _loaded_model("gemini-4-neon", _FakeModels())
    assert "tools" not in model._build_generation_config(100)
    assert model._build_generation_config(100, enable_web_search=True)["tools"] == [{"google_search": {}}]


def test_structured_output_overrides_still_win_over_the_default_config():
    model = _loaded_model("gemini-4-neon", _FakeModels())
    config = model._build_generation_config(100, response_mime_type="application/json")
    assert config["response_mime_type"] == "application/json"
    assert "tools" not in config


def test_a_model_without_the_feature_never_gets_the_search_tool(monkeypatch):
    model = _loaded_model("gemini-4-neon", _FakeModels())
    monkeypatch.setattr(model, "_supports_web_search", lambda: False)
    assert "tools" not in model._build_generation_config(100, enable_web_search=True)


@pytest.mark.asyncio
async def test_generate_response_searches_by_default_and_can_opt_out():
    models = _FakeModels(response=_chunk("answer"))
    model = _loaded_model("gemini-4-neon", models)
    await model.generate_response("question", max_tokens=50)
    await model.generate_response("question", max_tokens=50, enable_web_search=False)
    assert models.calls[0]["config"]["tools"] == [{"google_search": {}}]
    assert "tools" not in models.calls[1]["config"]


@pytest.mark.asyncio
async def test_internal_prompt_calls_stay_ungrounded_unless_asked():
    models = _FakeModels(response=_chunk("answer"))
    model = _loaded_model("gemini-4-neon", models)
    await call_model_with_prompt(model, prompt="summarize", max_tokens=50)
    await call_model_with_prompt(model, prompt="research", max_tokens=50, enable_web_search=True)
    assert "tools" not in models.calls[0]["config"]
    assert models.calls[1]["config"]["tools"] == [{"google_search": {}}]


@pytest.mark.asyncio
async def test_generate_response_appends_grounding_sources_once_per_page():
    sources = [_web("https://a.example/x", "A"), _web("https://a.example/x", "A again"), _web("https://b.example/y")]
    model = _loaded_model("gemini-4-neon", _FakeModels(response=_chunk("answer", sources=sources)))
    result = await model.generate_response("question", max_tokens=50)
    assert result == "answer\n\n**📚 Sources:**\n• [A](https://a.example/x)\n• [https://b.example/y](https://b.example/y)\n"


@pytest.mark.asyncio
async def test_sources_are_capped_at_five_and_titles_cannot_break_the_link():
    sources = [_web(f"https://s{n}.example", f"Title [{n}]") for n in range(7)]
    model = _loaded_model("gemini-4-neon", _FakeModels(response=_chunk("answer", sources=sources)))
    result = await model.generate_response("question", max_tokens=50)
    assert result.count("• [") == 5
    assert "• [Title (0)](https://s0.example)" in result


@pytest.mark.asyncio
async def test_predict_never_appends_sources():
    model = _loaded_model("gemini-4-neon", _FakeModels(response=_chunk("answer")))
    assert await model.predict("question") == "answer"


@pytest.mark.asyncio
async def test_conversation_stream_sends_real_messages_with_search_and_yields_chunks():
    models = _FakeModels(stream_chunks=[_chunk("Hel"), _chunk("lo")])
    model = _loaded_model("gemini-4-neon", models)
    received = [
        text
        async for text in model._generate_from_messages_streaming(
            [
                {"role": "system", "content": "be terse"},
                {"role": "user", "content": "first"},
                {"role": "assistant", "content": "reply"},
                {"role": "user", "content": "second"},
            ]
        )
    ]
    assert received == ["Hel", "lo"]
    call = models.calls[0]
    assert call["config"]["system_instruction"] == "be terse"
    assert call["config"]["tools"] == [{"google_search": {}}]
    assert [content["role"] for content in call["contents"]] == ["user", "model", "user"]


@pytest.mark.asyncio
async def test_conversation_stream_honors_the_requested_output_budget():
    models = _FakeModels(stream_chunks=[_chunk("ok")])
    model = _loaded_model("gemini-4-neon", models)
    _ = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}], max_tokens=123)]
    assert models.calls[0]["config"]["max_output_tokens"] == 123


@pytest.mark.asyncio
async def test_conversation_stream_ends_with_the_grounding_sources():
    chunks = [_chunk("Hel"), _chunk("lo", sources=[_web("https://a.example", "A")])]
    model = _loaded_model("gemini-4-neon", _FakeModels(stream_chunks=chunks))
    received = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])]
    assert received == ["Hel", "lo", "\n\n**📚 Sources:**\n• [A](https://a.example)\n"]


@pytest.mark.asyncio
async def test_conversation_stream_delivers_the_first_chunk_before_the_reply_finishes():
    models = _FakeModels(stream_chunks=[_chunk("first"), _chunk("second")], delay=0.2)
    model = _loaded_model("gemini-4-neon", models)
    stream = model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])
    started = time.monotonic()
    first = await stream.__anext__()
    elapsed = time.monotonic() - started
    assert first == "first"
    assert elapsed < 0.35
    await stream.aclose()


@pytest.mark.asyncio
async def test_conversation_stream_reports_a_safety_block_instead_of_an_empty_reply():
    rating = SimpleNamespace(
        category=SimpleNamespace(name="HARM_CATEGORY_DANGEROUS_CONTENT"),
        probability=SimpleNamespace(name="HIGH"),
    )
    blocked = _chunk(finish="SAFETY")
    blocked.candidates[0].safety_ratings = [rating]
    model = _loaded_model("gemini-4-neon", _FakeModels(stream_chunks=[blocked]))
    with pytest.raises(RuntimeError, match="HARM_CATEGORY_DANGEROUS_CONTENT: HIGH"):
        _ = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])]


@pytest.mark.asyncio
async def test_conversation_stream_reports_an_empty_stream():
    model = _loaded_model("gemini-4-neon", _FakeModels(stream_chunks=[]))
    with pytest.raises(RuntimeError, match="empty response stream"):
        _ = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])]


@pytest.mark.asyncio
async def test_conversation_stream_surfaces_provider_errors_unwrapped():
    class FailingModels(_FakeModels):
        def generate_content_stream(self, *, model, contents, config):
            raise ConnectionError("network down")

    model = _loaded_model("gemini-4-neon", FailingModels())
    with pytest.raises(ConnectionError, match="network down"):
        _ = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])]


@pytest.mark.asyncio
async def test_stream_predict_stays_ungrounded():
    models = _FakeModels(stream_chunks=[_chunk("hi")])
    model = _loaded_model("gemini-4-neon", models)
    assert [text async for text in model.stream_predict("hi")] == ["hi"]
    assert "tools" not in models.calls[0]["config"]


@pytest.mark.asyncio
async def test_conversation_stream_requires_a_loaded_model():
    model = GeminiModel(Path("gemini"), {ModelCapability.REASONING})
    with pytest.raises(RuntimeError, match="must be loaded"):
        _ = [text async for text in model._generate_from_messages_streaming([{"role": "user", "content": "hi"}])]


@pytest.mark.asyncio
async def test_generate_from_messages_sends_the_real_message_list_with_search():
    png = "aGk="
    models = _FakeModels(response=_chunk("answer"))
    model = _loaded_model("gemini-4-neon", models)
    result = await model.generate_from_messages(
        [
            {"role": "system", "content": "be terse"},
            {"role": "user", "content": "first"},
            {"role": "assistant", "content": "reply"},
            {"role": "user", "content": [
                {"type": "text", "text": "look"},
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{png}"}},
            ]},
        ],
        max_tokens=77,
    )
    assert result == "answer"
    call = models.calls[0]
    assert call["config"]["system_instruction"] == "be terse"
    assert call["config"]["max_output_tokens"] == 77
    assert call["config"]["tools"] == [{"google_search": {}}]
    assert [content["role"] for content in call["contents"]] == ["user", "model", "user"]
    assert call["contents"][2]["parts"][1] == {"inline_data": {"mime_type": "image/png", "data": b"hi"}}


@pytest.mark.asyncio
async def test_generate_from_messages_can_opt_out_of_search():
    models = _FakeModels(response=_chunk("answer"))
    model = _loaded_model("gemini-4-neon", models)
    await model.generate_from_messages([{"role": "user", "content": "hi"}], enable_web_search=False)
    assert "tools" not in models.calls[0]["config"]


@pytest.mark.asyncio
async def test_chat_completion_no_longer_flattens_the_conversation():
    models = _FakeModels(response=_chunk("answer"))
    model = _loaded_model("gemini-4-neon", models)
    reply = await model.chat_completion([
        {"role": "system", "content": "be terse"},
        {"role": "user", "content": "hi"},
    ])
    assert reply["content"] == "answer"
    assert models.calls[0]["config"]["system_instruction"] == "be terse"
    assert isinstance(models.calls[0]["contents"], list)


@pytest.mark.asyncio
async def test_generate_from_messages_wraps_sdk_errors_and_needs_a_loaded_model():
    class FailingModels(_FakeModels):
        def generate_content(self, *, model, contents, config):
            raise ConnectionError("network down")

    model = _loaded_model("gemini-4-neon", FailingModels())
    with pytest.raises(RuntimeError, match="Failed to generate response: network down"):
        await model.generate_from_messages([{"role": "user", "content": "hi"}])
    with pytest.raises(RuntimeError, match="not loaded"):
        await GeminiModel(Path("gemini"), {ModelCapability.REASONING}).generate_from_messages([{"role": "user", "content": "hi"}])
