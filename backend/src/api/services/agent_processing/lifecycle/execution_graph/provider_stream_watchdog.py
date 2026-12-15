"""Silence detection for provider token streams.

A provider stream can go quiet for minutes: the model may be thinking or searching, or the network may have stalled underneath an open connection. Neither produces an error, so without a watchdog the run just appears frozen.
"""

from __future__ import annotations

import asyncio
import sys
import time
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from typing import Any, AsyncIterator, Awaitable, Callable, Iterator, Optional, Sequence, Tuple

# Seconds of silence after which the user is told Basil is still waiting. Each threshold fires at most once per silence, so a long stall adds a couple of timeline rows rather than one per second.
QUIET_NOTICE_AFTER_SECONDS: Tuple[float, ...] = (30.0, 90.0)

QuietNotice = Callable[[float], Awaitable[None]]

_STREAM_ACTIVITY_RECORDER: ContextVar[Optional[Callable[[], None]]] = ContextVar(
    "basil_stream_activity_recorder",
    default=None,
)
_BYTE_STREAM_WRAPPER_CACHE: dict[type, type] = {}


def record_stream_activity() -> None:
    """Reset the active inner-loop stream silence timer when raw bytes or keepalive events arrive."""
    recorder = _STREAM_ACTIVITY_RECORDER.get()
    if recorder is not None:
        recorder()


@contextmanager
def bind_stream_activity_recorder(recorder: Callable[[], None]) -> Iterator[None]:
    """Bind ``recorder`` for the current async task and any child tasks it spawns."""
    token = _STREAM_ACTIVITY_RECORDER.set(recorder)
    try:
        yield
    finally:
        _STREAM_ACTIVITY_RECORDER.reset(token)


def _wrap_response_async_byte_stream(response: Any) -> None:
    stream = getattr(response, "stream", None)
    if stream is None or getattr(stream, "_basil_activity_wrapped", False):
        return
    base = next((cls for cls in type(stream).__mro__ if cls.__name__ == "AsyncByteStream"), None)
    if base is None:
        root_module = sys.modules.get(type(response).__module__.split(".", 1)[0])
        base = getattr(root_module, "AsyncByteStream", object)
    wrapper_cls = _BYTE_STREAM_WRAPPER_CACHE.get(base)
    if wrapper_cls is None:
        class _ActivityTrackingAsyncByteStream(base):  # type: ignore[valid-type,misc]
            _basil_activity_wrapped = True

            def __init__(self, inner: Any) -> None:
                self._inner = inner

            async def __aiter__(self) -> AsyncIterator[bytes]:
                async for chunk in self._inner:
                    if chunk:
                        record_stream_activity()
                    yield chunk

            async def aclose(self) -> None:
                aclose = getattr(self._inner, "aclose", None)
                if aclose is not None:
                    await aclose()

        wrapper_cls = _ActivityTrackingAsyncByteStream
        _BYTE_STREAM_WRAPPER_CACHE[base] = wrapper_cls
    response.stream = wrapper_cls(stream)


class _ActivityTrackingAsyncTransport:
    """Wraps an httpx or httpx2 async transport so headers and every received byte chunk count as stream activity."""

    _basil_activity_wrapped = True

    def __init__(self, inner: Any) -> None:
        self._inner = inner

    async def handle_async_request(self, request: Any) -> Any:
        response = await self._inner.handle_async_request(request)
        record_stream_activity()
        _wrap_response_async_byte_stream(response)
        return response

    async def aclose(self) -> None:
        aclose = getattr(self._inner, "aclose", None)
        if aclose is not None:
            await aclose()

    async def __aenter__(self) -> "_ActivityTrackingAsyncTransport":
        aenter = getattr(self._inner, "__aenter__", None)
        if aenter is not None:
            await aenter()
        return self

    async def __aexit__(self, exc_type: Any = None, exc_value: Any = None, traceback: Any = None) -> None:
        aexit = getattr(self._inner, "__aexit__", None)
        if aexit is not None:
            await aexit(exc_type, exc_value, traceback)


def install_async_httpx_stream_activity_tracking(http_client: Any) -> None:
    """Idempotently wrap an httpx or httpx2 AsyncClient's transports to record raw socket bytes as stream activity."""
    if http_client is None:
        return
    transport = getattr(http_client, "_transport", None)
    if (
        transport is not None
        and not getattr(transport, "_basil_activity_wrapped", False)
        and callable(getattr(transport, "handle_async_request", None))
    ):
        http_client._transport = _ActivityTrackingAsyncTransport(transport)
    mounts = getattr(http_client, "_mounts", None)
    if isinstance(mounts, dict):
        for pattern, mounted_transport in list(mounts.items()):
            if (
                mounted_transport is not None
                and not getattr(mounted_transport, "_basil_activity_wrapped", False)
                and callable(getattr(mounted_transport, "handle_async_request", None))
            ):
                mounts[pattern] = _ActivityTrackingAsyncTransport(mounted_transport)


class ProviderStreamIdleTimeout(RuntimeError):
    """Raised when a provider stream delivers nothing for longer than its idle limit."""

    def __init__(self, idle_seconds: float) -> None:
        super().__init__(f"The model produced no data for {int(idle_seconds)} seconds")
        self.idle_seconds = idle_seconds


async def watch_provider_stream(
    stream: AsyncIterator[Any],
    *,
    on_quiet: Optional[QuietNotice] = None,
    notice_after_seconds: Sequence[float] = QUIET_NOTICE_AFTER_SECONDS,
    idle_timeout_seconds: Optional[float] = None,
    tick_seconds: float = 1.0,
    clock: Callable[[], float] = time.monotonic,
) -> AsyncIterator[Any]:
    """Yield every event from ``stream`` while watching for silence.

    ``on_quiet`` is awaited with the current silence length each time a threshold in ``notice_after_seconds`` is crossed. When ``idle_timeout_seconds`` is set, silence that long cancels the stream and raises ``ProviderStreamIdleTimeout``. Any event, including a keepalive, resets the silence.
    """
    iterator = stream.__aiter__()

    async def _next_event() -> Tuple[bool, Any]:
        try:
            return True, await iterator.__anext__()
        except StopAsyncIteration:
            return False, None

    pending: Optional["asyncio.Future[Tuple[bool, Any]]"] = None
    thresholds = sorted(notice_after_seconds)
    last_event_at = clock()
    notices_sent = 0
    try:
        while True:
            pending = asyncio.ensure_future(_next_event())
            while True:
                done, _ = await asyncio.wait({pending}, timeout=tick_seconds)
                if done:
                    break
                idle = clock() - last_event_at
                if idle_timeout_seconds is not None and idle >= idle_timeout_seconds:
                    raise ProviderStreamIdleTimeout(idle)
                if on_quiet is not None:
                    while notices_sent < len(thresholds) and idle >= thresholds[notices_sent]:
                        notices_sent += 1
                        await on_quiet(idle)
            has_event, event = pending.result()
            pending = None
            if not has_event:
                return
            last_event_at = clock()
            notices_sent = 0
            yield event
    finally:
        if pending is not None and not pending.done():
            pending.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await pending
        aclose = getattr(iterator, "aclose", None)
        if aclose is not None:
            with suppress(Exception):
                await aclose()
