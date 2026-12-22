import { describe, expect, it } from 'vitest';
import { mapMeetingListItems, shortFormattedDuration } from './meetingListItems';

describe('meeting history mapping', () => {
  it('maps backend snake_case rows to MeetingListItemDTO and drops undecodable rows', () => {
    const items = mapMeetingListItems([
      {
        id: 'm1',
        name: 'Standup',
        purpose: null,
        participants: ['Ana'],
        start_time: '2026-12-15T09:00:00Z',
        end_time: null,
        duration_seconds: 2730,
        is_post_processed: true,
        analysis_summary: { count: 2, latest_filename: 'a.json', latest_timestamp: 't', pending_action_count: 1 },
        session_id: 's1',
        audio_source: 'Microphone',
        members: [{ id: 'm1', source: 'Microphone', is_post_processed: true }],
      },
      { id: 'broken', name: 'No start' },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'm1',
      startTime: '2026-12-15T09:00:00Z',
      isPostProcessed: true,
      analysisSummary: { count: 2, latestFilename: 'a.json', pendingActionCount: 1 },
      sessionId: 's1',
      shortFormattedDuration: '45m',
    });
    expect(mapMeetingListItems({ not: 'an array' })).toEqual([]);
  });

  it('formats short durations like MeetingListItem', () => {
    expect(shortFormattedDuration(null)).toBe('—');
    expect(shortFormattedDuration(42.9)).toBe('42s');
    expect(shortFormattedDuration(60)).toBe('1m');
  });
});
