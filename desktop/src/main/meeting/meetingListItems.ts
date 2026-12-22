type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {};
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Port of `MeetingListItem.shortFormattedDuration`. */
export function shortFormattedDuration(durationSeconds: number | null): string {
  if (durationSeconds === null) return '—';
  const minutes = Math.floor(durationSeconds / 60);
  return minutes > 0 ? `${minutes}m` : `${Math.floor(durationSeconds)}s`;
}

/** Port of the `MeetingListItem` decoding plus `MeetingBridgePublisher`'s mapping to `MeetingListItemDTO`. Items missing a required field are dropped, as a Swift decode failure would drop them. */
export function mapMeetingListItems(raw: unknown): JsonRecord[] {
  if (!Array.isArray(raw)) return [];
  const items: JsonRecord[] = [];
  for (const entry of raw) {
    const item = asRecord(entry);
    const id = str(item.id);
    const name = str(item.name);
    const startTime = str(item.start_time);
    if (!id || name === null || !startTime || !Array.isArray(item.participants) || typeof item.is_post_processed !== 'boolean') {
      continue;
    }
    const durationSeconds = num(item.duration_seconds);
    const summary = item.analysis_summary ? asRecord(item.analysis_summary) : null;
    items.push({
      id,
      name,
      purpose: str(item.purpose),
      participants: item.participants.filter((p): p is string => typeof p === 'string'),
      startTime,
      endTime: str(item.end_time),
      durationSeconds,
      isPostProcessed: item.is_post_processed,
      analysisSummary: summary
        ? {
            count: num(summary.count) ?? 0,
            latestFilename: str(summary.latest_filename) ?? '',
            latestTimestamp: str(summary.latest_timestamp) ?? '',
            pendingActionCount: num(summary.pending_action_count),
          }
        : null,
      sessionId: str(item.session_id),
      audioSource: str(item.audio_source),
      members: Array.isArray(item.members)
        ? item.members.map((m) => {
            const member = asRecord(m);
            return {
              id: str(member.id) ?? '',
              source: str(member.source),
              isPostProcessed: member.is_post_processed === true,
              startTime: str(member.start_time),
              durationSeconds: num(member.duration_seconds),
              timelineOffsetSeconds: num(member.timeline_offset_seconds),
              recordingPartIndex: num(member.recording_part_index),
            };
          })
        : null,
      shortFormattedDuration: shortFormattedDuration(durationSeconds),
    });
  }
  return items;
}
