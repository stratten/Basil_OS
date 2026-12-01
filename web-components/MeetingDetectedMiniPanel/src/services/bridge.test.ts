// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { dismissMeeting, registerMeetingsHandler, startMeeting } from './bridge'
import type { MeetingInfo } from '../types'

function meeting(promptKey: string): MeetingInfo {
  return {
    promptKey,
    appName: 'Zoom',
    bundleID: 'us.zoom.xos',
    mode: 'prompt',
    displayTitle: 'Zoom',
    calendarTitle: '',
    calendarName: '',
    calendarAttendees: [],
    calendarJoinURL: '',
    calendarHasCallInfo: false,
    calendarEventID: '',
    canJoinMeeting: false,
  }
}

describe('meeting detected panel bridge', () => {
  afterEach(() => {
    delete window.webkit
  })

  it('tells Swift which card was joined or dismissed', () => {
    const postMessage = vi.fn()
    window.webkit = { messageHandlers: { meetingDetectedPanelBridge: { postMessage } } }

    startMeeting('evt-a@1')
    dismissMeeting('audio:us.zoom.xos:2')

    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'startMeeting', promptKey: 'evt-a@1' })
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: 'dismissMeeting', promptKey: 'audio:us.zoom.xos:2' })
  })

  it('hands the whole ordered list to the registered handler on each update', () => {
    const handler = vi.fn()
    registerMeetingsHandler(handler)

    window.basilMeetingDetectedPanel?.onMeetingsChanged([meeting('a'), meeting('b')])
    window.basilMeetingDetectedPanel?.onMeetingsChanged([meeting('b')])

    expect(handler).toHaveBeenNthCalledWith(1, [meeting('a'), meeting('b')])
    expect(handler).toHaveBeenNthCalledWith(2, [meeting('b')])
  })
})
