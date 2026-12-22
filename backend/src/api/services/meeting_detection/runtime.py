"""Runtime loop for mechanical meeting detection.

Deliberately mirrors the *shape* of ``ambient_suggestions.runtime`` (singleton,
``start``/``stop``/``apply_settings``/``run_once``, ``_run_loop`` on a cadence)
but shares nothing else: no LLM, no store, no record model, no capability list.
Each tick is a cheap probe of the client's meeting-app audio activity plus an
optional calendar read; detection policy (rising/falling edges, cooldown,
calendar gating, prompt-vs-auto-start) lives here in cross-platform Python.
"""

from __future__ import annotations

import asyncio
import math
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from api.core.logging.api_logger import api_logger
from api.core.models.preferences import MeetingDetectionSettings
from api.core.preferences.preferences_io import load_preferences
from api.services.websocket_connection_manager import broadcast_json_text

from .audio_activity_bridge import request_swift_audio_probe
from .calendar_event_bridge import request_swift_calendar_probe

_runtime: Optional["MeetingDetectionRuntime"] = None

# A call is over once its app has missed probes (not both input and output running) for about this long, at least two in a row. Until then the call keeps its identity and whatever the person dismissed stays dismissed, so a brief drop in the audio streams, such as a mute that closes the mic, does not read as a new call. Once the call is over its dismissal and the app's cooldown are cleared, so the next call in that app is offered straight away.
CALL_END_CONFIRM_SECONDS = 15.0
MIN_CALL_END_CONFIRM_PROBES = 2


class MeetingDetectionRuntime:
    """Owns the mechanical meeting-detection probe loop."""

    def __init__(self) -> None:
        self.settings: MeetingDetectionSettings = load_preferences().meeting_detection
        self.task: Optional[asyncio.Task] = None
        self.logger = api_logger.getChild("meeting_detection_runtime")

        # Edge-detection state.
        self._active_bundle_ids: set[str] = set()
        self._missing_counts: Dict[str, int] = {}
        # Apps whose end countdown the client has been told about, so a later return of audio can say it was called off.
        self._announced_endings: set[str] = set()
        # bundle_id -> datetime a detection was last surfaced (cooldown gate).
        self._last_surfaced: Dict[str, datetime] = {}
        # calendar_event_id -> datetime a join prompt was last surfaced.
        self._surfaced_calendar_event_ids: Dict[str, datetime] = {}
        # calendar_event_id -> unix timestamp the backing event ends, for
        # backend-driven auto-dismiss of stale calendar-sourced join prompts.
        self._surfaced_calendar_event_end_times: Dict[str, float] = {}
        # Prompt keys the person dismissed, joined, or let expire. A key names one meeting: a calendar event occurrence, or one call in a meeting app. Dismissals last until the backend restarts (the app session), so they are not cleared by stop() or by a settings change.
        self._dismissed_prompt_keys: set[str] = set()
        # Per meeting app: which call it is in, so a dismissal outlives drops in the audio streams but not the call itself. The entry is removed when the call is confirmed over.
        self._audio_call_number: Dict[str, int] = {}
        self._audio_call_prompt_key: Dict[str, str] = {}
        # Consecutive probes on which an app that is in a call was not in one.
        self._call_missed_probes: Dict[str, int] = {}
        # Apps whose call was confirmed over; the next probe that finds one in a call again treats it as a new call even if the inactivity countdown has not removed it from the active set yet.
        self._call_over_bundle_ids: set[str] = set()
        # Per meeting app: the calendar occurrence the current call fell inside, so dismissing that call's prompt also silences the calendar prompt for the same meeting.
        self._audio_call_event_key: Dict[str, str] = {}
        # Calendar occurrences the person joined from the calendar prompt. The first call that starts inside one is that meeting, so it is not prompted for; dismissing a calendar prompt without joining says nothing about later calls.
        self._joined_event_keys: set[str] = set()

        self.last_probe_time: Optional[datetime] = None
        self.last_status_message: Optional[str] = None
        self.next_probe_time: Optional[datetime] = None

    # MARK: - Lifecycle

    async def start(self) -> None:
        if self.task and not self.task.done():
            return
        if not self.settings.enabled:
            self.logger.info("Meeting detection disabled; runtime loop not started")
            return
        self.next_probe_time = datetime.now()
        self.task = asyncio.create_task(self._run_loop())
        self.logger.info("Meeting detection loop starting (poll=%.1fs, mode=%s)", self.settings.poll_seconds, self.settings.mode)

    async def stop(self) -> None:
        if not self.task:
            return
        self.task.cancel()
        try:
            await self.task
        except asyncio.CancelledError:
            pass
        self.task = None
        self.next_probe_time = None
        # Reset edge state so a restart re-surfaces an in-progress call.
        self._active_bundle_ids.clear()
        self._missing_counts.clear()
        self._call_missed_probes.clear()
        self._announced_endings.clear()
        self._surfaced_calendar_event_ids.clear()
        self._surfaced_calendar_event_end_times.clear()
        # Dismissals and the call bookkeeping stay: turning detection off and on again mid-call must not bring back a prompt the person dismissed.
        self.logger.info("Meeting detection loop stopped")

    async def apply_settings(self, settings: MeetingDetectionSettings) -> None:
        self.settings = settings
        if not settings.enabled:
            await self.stop()

    def is_running(self) -> bool:
        return self.task is not None and not self.task.done()

    # MARK: - Detection

    async def run_once(self) -> None:
        """Probe the client once and apply calendar/audio detection policy."""
        self.last_probe_time = datetime.now()

        await self._expire_stale_calendar_prompts()

        joinable_events = await self._probe_calendar_events()
        if joinable_events is not None:
            # A prompt already shown for a meeting the calendar no longer has in this form (moved, canceled, declined) is taken back before anything new is offered, so the cards follow the calendar as it is now and not as it was when they were raised.
            await self._withdraw_missing_calendar_prompts(joinable_events)
            await self._surface_joinable_calendar_events(self._joinable_now(joinable_events))

        probe = await request_swift_audio_probe(self.settings.excluded_bundle_ids)
        if not probe.get("success"):
            self.last_status_message = probe.get("message") or "Probe failed"
            self.logger.debug("Meeting probe unsuccessful: %s", self.last_status_message)
            return

        active_apps: List[dict] = probe.get("active_meeting_apps") or []
        calendar_event: Optional[dict] = probe.get("current_calendar_event")
        self.logger.debug("Audio probe returned %d active meeting app(s)", len(active_apps))

        # Filter out excluded apps by name.
        excluded = set(self.settings.excluded_app_names)
        active_apps = [a for a in active_apps if a.get("name") not in excluded]

        # Calendar gate: when required, only actionable calendar events with
        # call/join info qualify (suppresses generic calendar blocks).
        calendar_gated_out = (
            self.settings.require_calendar_match
            and (not calendar_event or calendar_event.get("has_call_info") is not True)
        )
        eligible_apps = [] if calendar_gated_out else active_apps

        eligible_ids = {a.get("bundle_id") for a in eligible_apps if a.get("bundle_id")}
        apps_by_id = {a.get("bundle_id"): a for a in eligible_apps if a.get("bundle_id")}

        # An app whose call was confirmed over and that is in a call again has started a new call, whether or not the inactivity countdown has dropped it from the active set.
        restarted = self._advance_call_end_state(eligible_ids)
        rising = (eligible_ids - self._active_bundle_ids) | restarted
        still_active = eligible_ids & self._active_bundle_ids
        possibly_gone = self._active_bundle_ids - eligible_ids

        # Reset debounce for apps still producing audio.
        for bundle_id in still_active:
            self._missing_counts.pop(bundle_id, None)
            if bundle_id in self._announced_endings:
                self._announced_endings.discard(bundle_id)
                await self._surface_end_canceled(bundle_id)

        # Rising edges: surface, unless the person already dismissed this meeting, or the app is in cooldown.
        for bundle_id in rising:
            app = apps_by_id.get(bundle_id, {})
            prompt_key = self._prompt_key_for_audio_call(bundle_id, calendar_event)
            if prompt_key in self._dismissed_prompt_keys:
                self.last_status_message = f"Dismissed meeting still in progress: {app.get('name', bundle_id)}"
                self.logger.debug(self.last_status_message)
            elif self._is_in_cooldown(bundle_id):
                self.last_status_message = f"Cooldown active for {app.get('name', bundle_id)}"
                self.logger.debug(self.last_status_message)
            else:
                await self._surface_detected(app, calendar_event, prompt_key)
                self._last_surfaced[bundle_id] = datetime.now()
            self._active_bundle_ids.add(bundle_id)
            self._missing_counts.pop(bundle_id, None)

        # Falling edges: debounce via the configured inactivity timeout, then
        # (if enabled) surface an end.
        end_ticks = self._end_debounce_ticks()
        for bundle_id in list(possibly_gone):
            count = self._missing_counts.get(bundle_id, 0) + 1
            self._missing_counts[bundle_id] = count
            if count == 1 and end_ticks > 1 and self.settings.auto_end:
                # The end fires on the end_ticks-th missed probe, so it is (end_ticks - 1) probes after this first one.
                self._announced_endings.add(bundle_id)
                await self._surface_ending(bundle_id, (end_ticks - 1) * max(self.settings.poll_seconds, 1.0))
            if count >= end_ticks:
                self._active_bundle_ids.discard(bundle_id)
                self._missing_counts.pop(bundle_id, None)
                self._announced_endings.discard(bundle_id)
                if self.settings.auto_end:
                    await self._surface_ended(bundle_id)

        if not self.last_status_message:
            self.last_status_message = f"{len(eligible_ids)} active meeting app(s)"

    async def _probe_calendar_events(self) -> Optional[List[dict]]:
        """The joinable events the client read from the calendar, or None when the read failed. A failed read says nothing about the calendar, so it must never be treated as an empty one."""
        now = datetime.now(timezone.utc)
        window_start = now - timedelta(minutes=self.settings.calendar_join_grace_minutes)
        window_end = now + timedelta(minutes=self.settings.calendar_join_lead_minutes)

        probe = await request_swift_calendar_probe(
            self._iso_timestamp(window_start),
            self._iso_timestamp(window_end),
        )
        if not probe.get("success"):
            self.logger.debug("Calendar probe unsuccessful: %s", probe.get("message") or "Probe failed")
            return None

        events: List[dict] = probe.get("joinable_events") or []
        self.logger.debug("Calendar probe returned %d joinable event(s)", len(events))
        if events:
            event_summaries = [
                {
                    "event_id": event.get("event_identifier"),
                    "title": event.get("title"),
                    "has_join_url": bool(event.get("join_url")),
                }
                for event in events
            ]
            self.logger.info("Joinable calendar events found: %s", event_summaries)
        return events

    def _joinable_now(self, events: List[dict], now_ts: Optional[float] = None) -> List[dict]:
        """The events that may be offered for joining at this moment: ones that start within the lead before or the grace after now, and have not ended.

        The client returns every event that overlaps the probe window, which also includes a meeting that started long ago and is still running, and one that ended a few minutes ago. Neither is a meeting to join now, so a prompt for them would arrive late or after the meeting was over. An event with no times is passed through, because there is nothing to judge it by.
        """
        now = datetime.now(timezone.utc).timestamp() if now_ts is None else now_ts
        earliest_start = now - self.settings.calendar_join_grace_minutes * 60
        latest_start = now + self.settings.calendar_join_lead_minutes * 60
        eligible: List[dict] = []
        for event in events:
            start = event.get("start_timestamp")
            end = event.get("end_timestamp")
            if end is not None and float(end) <= now:
                continue
            if start is not None and not earliest_start <= float(start) <= latest_start:
                continue
            eligible.append(event)
        return eligible

    async def _withdraw_missing_calendar_prompts(self, events: List[dict]) -> None:
        """Take back the join prompts whose meeting is no longer on the calendar as a meeting.

        A prompt is tracked until its meeting's end time. If the occurrence it was raised for is missing from a successful calendar read while that end time is still ahead, the invite was moved to another time, canceled, or declined. The card is removed and the occurrence is forgotten without being dismissed, so a meeting that comes back (or the same invite at its new time, which has its own key) is offered as normal.
        """
        current_keys = {
            key
            for event in events
            for key in [self._calendar_occurrence_id(event)]
            if key
        }
        now_ts = datetime.now(timezone.utc).timestamp()
        withdrawn = [
            event_id
            for event_id, end_ts in self._surfaced_calendar_event_end_times.items()
            if now_ts < end_ts and event_id not in current_keys
        ]
        for event_id in withdrawn:
            self._surfaced_calendar_event_end_times.pop(event_id, None)
            self._surfaced_calendar_event_ids.pop(event_id, None)
            self.last_status_message = f"Calendar meeting prompt withdrawn: {event_id}"
            self.logger.info("Calendar meeting prompt withdrawn (no longer on the calendar): event_id=%s", event_id)
            await broadcast_json_text(
                {"event_type": "meeting_prompt_expired", "calendar_event_id": event_id, "prompt_key": event_id, "reason": "withdrawn"},
                log=self.logger,
            )

    async def _surface_joinable_calendar_events(self, events: List[dict]) -> None:
        for event in events:
            event_id = self._calendar_occurrence_id(event)
            if not event_id:
                self.logger.debug("Calendar event skipped because it had no stable identifier: %s", event.get("title"))
                continue

            if event_id in self._dismissed_prompt_keys:
                self.logger.debug("Calendar event suppressed by user action: %s", event_id)
                continue

            if self._is_calendar_event_in_cooldown(event_id):
                self.logger.debug("Calendar event suppressed by cooldown: %s", event_id)
                continue

            await self._surface_calendar_detected(event, event_id)
            self._surfaced_calendar_event_ids[event_id] = datetime.now()
            end_ts = event.get("end_timestamp")
            if end_ts is not None:
                self._surfaced_calendar_event_end_times[event_id] = float(end_ts)

    async def _expire_stale_calendar_prompts(self) -> None:
        """Auto-dismiss calendar-sourced join prompts whose event has ended
        with no user action taken. Treated identically to a manual dismiss:
        the event occurrence is added to the dismissed set (so it cannot
        resurface after cooldown) and a `meeting_prompt_expired` event tells
        any open client panel to hide the matching card. Audio prompts have
        their own keys and are out of scope here: they have no event end time and already
        have a better-suited end-of-life signal in the existing
        `auto_end`/`_surface_ended` falling-edge path.
        """
        now_ts = datetime.now(timezone.utc).timestamp()
        expired_ids = [
            event_id
            for event_id, end_ts in self._surfaced_calendar_event_end_times.items()
            if now_ts >= end_ts
        ]
        for event_id in expired_ids:
            self._surfaced_calendar_event_end_times.pop(event_id, None)
            if event_id in self._dismissed_prompt_keys:
                continue
            self._dismissed_prompt_keys.add(event_id)
            self.last_status_message = f"Calendar meeting prompt expired: {event_id}"
            self.logger.info(
                "Calendar meeting prompt auto-dismissed (end time passed): event_id=%s",
                event_id,
            )
            await broadcast_json_text(
                {"event_type": "meeting_prompt_expired", "calendar_event_id": event_id, "prompt_key": event_id},
                log=self.logger,
            )

    def _is_in_cooldown(self, bundle_id: str) -> bool:
        last = self._last_surfaced.get(bundle_id)
        if not last:
            return False
        return datetime.now() - last < timedelta(minutes=self.settings.cooldown_minutes)

    def _is_calendar_event_in_cooldown(self, event_id: str) -> bool:
        last = self._surfaced_calendar_event_ids.get(event_id)
        if not last:
            return False
        return datetime.now() - last < timedelta(minutes=self.settings.cooldown_minutes)

    def dismiss_prompt(self, prompt_key: str, joined: bool = False) -> None:
        """Stop prompting for one meeting: a calendar event occurrence, or one call in a meeting app.

        Dismissing a call's prompt also dismisses the calendar occurrence that call fell inside, so the calendar prompt for the same meeting does not follow it. Dismissing a calendar prompt covers only that prompt: a call that starts later may be a different call, so it is still offered. `joined` says the person joined from the calendar prompt, so the first call that starts inside that occurrence is the meeting they joined and is not prompted for.
        """
        self._dismissed_prompt_keys.add(prompt_key)
        if prompt_key.startswith("audio:"):
            for bundle_id, call_key in self._audio_call_prompt_key.items():
                event_key = self._audio_call_event_key.get(bundle_id)
                if call_key == prompt_key and event_key:
                    self._dismissed_prompt_keys.add(event_key)
        elif joined:
            self._joined_event_keys.add(prompt_key)
        self.logger.info("Meeting prompt dismissed by user action: %s joined=%s", prompt_key, joined)

    @staticmethod
    def _calendar_occurrence_id(event: Optional[dict]) -> Optional[str]:
        """Name one occurrence of a calendar event.

        The identifier EventKit gives is the same for every occurrence of a recurring event, so on its own a dismissal would silence the whole series. The start time tells the occurrences apart.
        """
        if not event:
            return None
        identifier = event.get("event_identifier") or event.get("join_url") or event.get("title")
        if not identifier:
            return None
        start = event.get("start_timestamp")
        if start is None:
            return str(identifier)
        return f"{identifier}@{int(float(start))}"

    def _call_end_confirm_ticks(self) -> int:
        """How many consecutive missed probes confirm that a call is over: about CALL_END_CONFIRM_SECONDS, never fewer than two."""
        poll_seconds = max(self.settings.poll_seconds, 1.0)
        return max(MIN_CALL_END_CONFIRM_PROBES, math.ceil(CALL_END_CONFIRM_SECONDS / poll_seconds))

    def _advance_call_end_state(self, eligible_ids: set[str]) -> set[str]:
        """Count missed probes for every app that is in a call, end the calls that have missed enough, and return the apps that have just started a new call after one ended."""
        ticks = self._call_end_confirm_ticks()
        for bundle_id in list(self._audio_call_prompt_key):
            if bundle_id in eligible_ids:
                self._call_missed_probes.pop(bundle_id, None)
                continue
            missed = self._call_missed_probes.get(bundle_id, 0) + 1
            if missed >= ticks:
                self._end_call(bundle_id)
            else:
                self._call_missed_probes[bundle_id] = missed
        restarted = eligible_ids & self._call_over_bundle_ids
        self._call_over_bundle_ids -= eligible_ids
        return restarted

    def _end_call(self, bundle_id: str) -> None:
        """A call is over: forget its identity and lift what was held against it, so the next call in this app is offered.

        The call's own dismissal is cleared outright. A calendar occurrence the call fell inside stays dismissed, so the calendar join prompt for that meeting does not come back. The app's cooldown is cleared so it does not hold back the next call.
        """
        prompt_key = self._audio_call_prompt_key.pop(bundle_id, None)
        self._audio_call_event_key.pop(bundle_id, None)
        self._call_missed_probes.pop(bundle_id, None)
        self._last_surfaced.pop(bundle_id, None)
        self._call_over_bundle_ids.add(bundle_id)
        if prompt_key is not None:
            self._dismissed_prompt_keys.discard(prompt_key)
        self.logger.info("Meeting call ended: app=%s key=%s", bundle_id, prompt_key)

    def _prompt_key_for_audio_call(self, bundle_id: str, calendar_event: Optional[dict]) -> str:
        """Name the call an app is in.

        An app that is still in the call it was in keeps that call's key, whatever the person dismissed. An app with no current call starts a new one, which always gets its own key: a call that begins inside a calendar event's window is not necessarily that meeting, so a dismissed calendar prompt never silences it. The one exception is a calendar occurrence the person joined from its prompt, whose first call is that meeting and starts out dismissed. The calendar occurrence the call falls inside is remembered, so dismissing the call's prompt also dismisses the calendar prompt for the same meeting.
        """
        stored_key = self._audio_call_prompt_key.get(bundle_id)
        if stored_key is not None:
            return stored_key

        call_number = self._audio_call_number.get(bundle_id, 0) + 1
        self._audio_call_number[bundle_id] = call_number
        prompt_key = f"audio:{bundle_id}:{call_number}"
        self._audio_call_prompt_key[bundle_id] = prompt_key
        linked_event = calendar_event if calendar_event and calendar_event.get("has_call_info") is True else None
        event_key = self._calendar_occurrence_id(linked_event)
        if event_key:
            self._audio_call_event_key[bundle_id] = event_key
            if event_key in self._joined_event_keys:
                self._joined_event_keys.discard(event_key)
                self._dismissed_prompt_keys.add(prompt_key)
        return prompt_key

    def _end_debounce_ticks(self) -> int:
        poll_seconds = max(self.settings.poll_seconds, 1.0)
        inactivity_seconds = max(self.settings.inactivity_timeout_minutes, 0.0) * 60
        ticks = max(1, math.ceil(inactivity_seconds / poll_seconds))
        if self.settings.auto_end:
            # The end is announced at the first quiet probe, and the configured inactivity period starts counting from that probe, so the end fires one full period later: `ticks` further quiet probes after the first. Counting the first quiet probe as part of the period would shorten every countdown by one probe interval and, for a period of a single probe, end the meeting at the very moment it was announced, with no countdown at all.
            ticks += 1
        return ticks

    async def _surface_detected(self, app: dict, calendar_event: Optional[dict], prompt_key: str) -> None:
        meeting = {
            "source": "audio",
            "prompt_key": prompt_key,
            "app_name": app.get("name"),
            "window_title": app.get("window_title"),
            "bundle_id": app.get("bundle_id"),
            "pid": app.get("pid"),
            "mode": self.settings.mode,
            "detected_at": datetime.now().isoformat(),
            "calendar_title": (calendar_event or {}).get("title") if self.settings.use_calendar_enrichment else None,
            "calendar_name": (calendar_event or {}).get("calendar_name") if self.settings.use_calendar_enrichment else None,
            "calendar_attendees": (calendar_event or {}).get("attendees", []) if self.settings.use_calendar_enrichment else [],
            "calendar_join_url": (calendar_event or {}).get("join_url") if self.settings.use_calendar_enrichment else None,
            "calendar_has_call_info": (calendar_event or {}).get("has_call_info", False),
        }
        self.last_status_message = f"Detected meeting: {meeting['app_name']}"
        self.logger.info("Meeting detected: %s (mode=%s)", meeting["app_name"], self.settings.mode)
        await broadcast_json_text(
            {"event_type": "meeting_detected", "meeting": meeting},
            log=self.logger,
        )

    async def _surface_calendar_detected(self, event: dict, event_id: str) -> None:
        meeting = {
            "source": "calendar",
            "prompt_key": event_id,
            "app_name": "Calendar",
            "bundle_id": "",
            "pid": None,
            "mode": self.settings.mode,
            "detected_at": datetime.now().isoformat(),
            "calendar_title": event.get("title"),
            "calendar_name": event.get("calendar_name"),
            "calendar_attendees": event.get("attendees", []),
            "calendar_join_url": event.get("join_url"),
            "calendar_has_call_info": event.get("has_call_info") is True,
            "calendar_event_id": event_id,
        }
        self.last_status_message = f"Detected calendar meeting: {meeting['calendar_title'] or event_id}"
        self.logger.info(
            "Calendar meeting prompt broadcast: event_id=%s title=%s",
            event_id,
            meeting["calendar_title"],
        )
        await broadcast_json_text(
            {"event_type": "meeting_detected", "meeting": meeting},
            log=self.logger,
        )

    async def _surface_ending(self, bundle_id: str, seconds_until_end: float) -> None:
        """Tell the client the meeting app has gone quiet and the recording will end at `ends_at` unless its audio returns first."""
        self.logger.info("Meeting end countdown started: %s (%.0fs)", bundle_id, seconds_until_end)
        await broadcast_json_text(
            {
                "event_type": "meeting_ending",
                "bundle_id": bundle_id,
                "seconds_until_end": seconds_until_end,
                "ends_at": time.time() + seconds_until_end,
            },
            log=self.logger,
        )

    async def _surface_end_canceled(self, bundle_id: str) -> None:
        """Tell the client the meeting app's audio came back, so the end countdown it was showing no longer applies."""
        self.logger.info("Meeting end countdown called off: %s (audio returned)", bundle_id)
        await broadcast_json_text(
            {"event_type": "meeting_end_canceled", "bundle_id": bundle_id},
            log=self.logger,
        )

    async def _surface_ended(self, bundle_id: str) -> None:
        self.last_status_message = f"Meeting ended: {bundle_id}"
        self.logger.info("Meeting ended: %s", bundle_id)
        await broadcast_json_text(
            {"event_type": "meeting_ended", "bundle_id": bundle_id},
            log=self.logger,
        )

    # MARK: - Status

    def get_status(self) -> dict:
        return {
            "initialized": True,
            "enabled": self.settings.enabled,
            "is_running": self.is_running(),
            "mode": self.settings.mode,
            "poll_seconds": self.settings.poll_seconds,
            "excluded_bundle_id_count": len(self.settings.excluded_bundle_ids),
            "inactivity_timeout_minutes": self.settings.inactivity_timeout_minutes,
            "calendar_join_lead_minutes": self.settings.calendar_join_lead_minutes,
            "calendar_join_grace_minutes": self.settings.calendar_join_grace_minutes,
            "use_calendar_enrichment": self.settings.use_calendar_enrichment,
            "require_calendar_match": self.settings.require_calendar_match,
            "auto_end": self.settings.auto_end,
            "active_bundle_ids": sorted(self._active_bundle_ids),
            "dismissed_prompt_count": len(self._dismissed_prompt_keys),
            "last_probe_time": self.last_probe_time.isoformat() if self.last_probe_time else None,
            "next_probe_time": self.next_probe_time.isoformat() if self.next_probe_time else None,
            "last_status_message": self.last_status_message,
        }

    @staticmethod
    def _iso_timestamp(value: datetime) -> str:
        return value.replace(microsecond=0).isoformat().replace("+00:00", "Z")

    # MARK: - Loop

    async def _run_loop(self) -> None:
        self.logger.info("Meeting detection loop started")
        try:
            while self.settings.enabled:
                self.last_status_message = None
                try:
                    await self.run_once()
                except Exception as exc:
                    self.logger.error("Meeting detection iteration failed: %s", exc, exc_info=True)
                interval_seconds = max(self.settings.poll_seconds, 1.0)
                self.next_probe_time = datetime.now() + timedelta(seconds=interval_seconds)
                await asyncio.sleep(interval_seconds)
        except asyncio.CancelledError:
            self.logger.info("Meeting detection loop canceled")
            raise


async def initialize_meeting_detection_runtime() -> None:
    global _runtime
    if _runtime is None:
        _runtime = MeetingDetectionRuntime()


async def cleanup_meeting_detection_runtime() -> None:
    global _runtime
    if _runtime is not None:
        await _runtime.stop()
    _runtime = None


def get_meeting_detection_runtime() -> Optional[MeetingDetectionRuntime]:
    return _runtime
