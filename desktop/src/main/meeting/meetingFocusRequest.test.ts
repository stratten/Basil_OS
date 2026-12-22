import { describe, expect, it } from 'vitest';
import { meetingFocusRequest } from './meetingIntents';

/** Vectors from Swift's `MeetingBridgeContractTests.testFocusRequestValidation`. */
describe('meetingFocusRequest', () => {
  it('accepts a transcript range and rejects missing, non-finite, or Boolean seconds', () => {
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: 0, endSeconds: 0 })).not.toBeNull();
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: 1 })).toBeNull();
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: Number.NaN, endSeconds: 2 })).toBeNull();
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: true, endSeconds: 2 })).toBeNull();
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: 3, endSeconds: 2 })).toBeNull();
    expect(meetingFocusRequest('transcript', { itemId: 'a', startSeconds: -1, endSeconds: 2 })).toBeNull();
  });

  it('limits the item ID and ignores seconds for companion focus', () => {
    expect(meetingFocusRequest('companion', { itemId: 'x'.repeat(129) })).toBeNull();
    expect(meetingFocusRequest('companion', { itemId: '' })).toBeNull();
    expect(meetingFocusRequest('companion', { itemId: 'x'.repeat(128) })).not.toBeNull();
    expect(meetingFocusRequest('companion', { itemId: 'a', startSeconds: 5 })?.startSeconds).toBeNull();
  });
});
