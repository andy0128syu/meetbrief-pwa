import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, createDemoMeetings } from '../src/db/database'
import { transcribeLiveWindow } from '../src/services/aiService'
import { AIServiceError } from '../src/services/geminiClient'
import { type LiveJob, type LiveStatus, LiveTranscriber } from '../src/services/liveTranscriber'
import type { AudioSegmentRecord, TranscriptEntry } from '../src/types/meeting'
import { applyLiveTranscript, linesOfRecording, nextImportOffset, replaceRecordedTranscript } from '../src/utils/liveMerge'
import { type AudioWindow, PCM_RATE, createAudioWindower, createDownsampler, encodeWav } from '../src/utils/pcm'

const entry = (timestampSec: number, source: TranscriptEntry['source'], text = source): TranscriptEntry => ({
  id: `${source}${timestampSec}${text}`, timestampSec, source, text, speaker: 'A', role: '未指定', isRefined: source !== 'web-speech',
})

describe('pcm', () => {
  it.each([44_100, 48_000, 16_000])('downsamples %i Hz without drift across calls', (rate) => {
    const down = createDownsampler(rate)
    let total = 0
    for (let sent = 0; sent < rate * 10; sent += 4096) total += down(new Float32Array(Math.min(4096, rate * 10 - sent))).length
    expect(Math.abs(total - PCM_RATE * 10)).toBeLessThanOrEqual(1)
  })

  it('writes a valid WAV header', async () => {
    const wav = encodeWav([new Int16Array(100), new Int16Array(50)])
    const view = new DataView(await wav.arrayBuffer())
    expect(wav.size).toBe(344)
    expect(view.getUint32(24, true)).toBe(PCM_RATE)
    expect(view.getUint32(40, true)).toBe(300)
  })

  it('cuts at silence and loses no audio', () => {
    const windows: AudioWindow[] = []
    const windower = createAudioWindower((w) => windows.push(w))
    let now = 0
    for (let sec = 0; sec < 100; sec += 1) {
      now += 1
      windower.push(new Int16Array(PCM_RATE).fill(sec === 37 ? 0 : 5000), now)
    }
    windower.flush(now)
    expect(windows[0].endSec).toBeGreaterThanOrEqual(37)
    expect(windows[0].endSec).toBeLessThanOrEqual(38)
    expect(windows.reduce((n, w) => n + w.samples.length, 0)).toBe(100 * PCM_RATE)
    windows.slice(1).forEach((w, i) => expect(w.startSec).toBeCloseTo(windows[i].endSec, 3))
  })
})

describe('LiveTranscriber', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const job = (startSec: number): LiveJob => ({ meetingId: 'm', startSec, endSec: startSec + 40, samples: new Int16Array(40 * PCM_RATE) })

  it('queues while failing, then catches up in one request', async () => {
    const done: Array<[number, number]> = []
    let fail = true
    let status: LiveStatus | undefined
    const live = new LiveTranscriber(async (j) => {
      if (fail) throw new AIServiceError('429')
      done.push([j.startSec, j.endSec])
    }, (s) => { status = s })
    live.enqueue(job(0))
    await vi.advanceTimersByTimeAsync(0)
    expect(status?.error).toContain('429')
    live.enqueue(job(40))
    fail = false
    await vi.advanceTimersByTimeAsync(3_000)
    expect(done).toEqual([[0, 80]])
    expect(status).toEqual({ busy: false, doneSec: 80, queuedSec: 0, error: '' })
  })

  it('an unusable reply does not block later audio and is retried at the end', async () => {
    const done: number[] = []
    let recordingEnded = false
    let status: LiveStatus | undefined
    const live = new LiveTranscriber(async (j) => {
      if (j.startSec === 0 && !recordingEnded) throw new Error('bad json')
      done.push(j.startSec)
    }, (s) => { status = s })
    live.enqueue(job(0))
    await vi.advanceTimersByTimeAsync(0)
    live.enqueue(job(40))
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toEqual([40])
    recordingEnded = true
    live.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toEqual([40, 0])
    expect(status).toEqual({ busy: false, doneSec: 80, queuedSec: 0, error: '' })
  })

  it('gives up a few attempts after the recording ended', async () => {
    const process = vi.fn(async () => { throw new AIServiceError('offline') })
    let status: LiveStatus | undefined
    const live = new LiveTranscriber(process, (s) => { status = s })
    live.enqueue(job(0))
    live.finish()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(process).toHaveBeenCalledTimes(8)
    expect(status?.error).toContain('AI 完整轉譯')
  })
})

describe('merging transcripts', () => {
  const meeting = { ...createDemoMeetings()[1], questions: [] }

  it('replaces only the rough captions of the same window', () => {
    const before = [entry(5, 'web-speech'), entry(20, 'web-speech'), entry(25, 'manual'), entry(50, 'web-speech')]
    const after = applyLiveTranscript({ ...meeting, transcript: before }, { startSec: 10, endSec: 45 }, [entry(12, 'ai-audio')], [])
    expect(after.transcript.map((t) => [t.timestampSec, t.source])).toEqual([
      [5, 'web-speech'], [12, 'ai-audio'], [25, 'manual'], [50, 'web-speech'],
    ])
  })

  it('keeps captions when the AI heard nothing', () => {
    const before = [entry(20, 'web-speech')]
    expect(applyLiveTranscript({ ...meeting, transcript: before }, { startSec: 0, endSec: 45 }, [], []).transcript).toEqual(before)
  })

  it('full transcription keeps typed notes and anything past where it stopped', () => {
    const before = [entry(10, 'ai-audio', 'old'), entry(20, 'manual'), entry(300, 'web-speech')]
    const after = replaceRecordedTranscript(before, { id: 'r', source: 'live-recording' }, [{ startSec: 0, endSec: 101 }], [entry(8, 'ai-audio'), entry(100, 'ai-audio')])
    expect(after.map((t) => t.timestampSec)).toEqual([8, 20, 100, 300])
  })

  it('transcribing an imported file again replaces its own lines only', () => {
    const file = { id: 'a', source: 'imported-file' } as const
    const all = [{ startSec: 0, endSec: 60 }]
    const other = { ...entry(12, 'ai-audio'), segmentId: 'b' }
    const once = replaceRecordedTranscript([entry(5, 'web-speech'), entry(20, 'manual'), other], file, all, [entry(8, 'ai-audio')])
    const twice = replaceRecordedTranscript(once, file, all, [entry(9, 'ai-audio')])
    expect(twice.map((t) => [t.timestampSec, t.segmentId])).toEqual([[5, undefined], [9, 'a'], [12, 'b'], [20, undefined]])
  })

  it('recognises lines of an earlier version when the meeting has one recording', () => {
    const file = { id: 'a', source: 'imported-file' } as const
    const all = [{ startSec: 0, endSec: 60 }]
    expect(linesOfRecording([entry(5, 'ai-audio')], file, all, true)).toHaveLength(1)
    expect(linesOfRecording([entry(5, 'ai-audio')], file, all, false)).toHaveLength(0)
  })

  it('puts imported files one after another', () => {
    const seg = (source: string, offsetSec: number, durationSec: number) => ({ source, offsetSec, durationSec }) as AudioSegmentRecord
    expect(nextImportOffset([seg('live-recording', 0, 900)])).toBe(0)
    expect(nextImportOffset([seg('imported-file', 0, 600), seg('imported-file', 600, 300)])).toBe(900)
  })
})

it('maps a live window onto the meeting timeline', async () => {
  vi.stubGlobal('FileReader', class {
    result = 'data:;base64,AA=='
    onloadend: (() => void) | null = null
    readAsDataURL() { queueMicrotask(() => this.onloadend?.()) }
  })
  vi.stubGlobal('fetch', async () => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
    transcript: [{ timestampSec: 3, speaker: '科長', role: '主席／長官', text: '請補充期程' }, { timestampSec: 999, text: '好' }],
    newQuestions: [{ timestampSec: 3, questionText: '請補充期程' }],
  }) }] } }] }))
  const { entries, questions } = await transcribeLiveWindow({
    audio: new Blob(['x']), startSec: 100, endSec: 140, meeting: createDemoMeetings()[0], glossary: [], speakerMarks: [],
    settings: { ...DEFAULT_AI_SETTINGS, geminiApiKey: 'k' },
  })
  expect(entries.map((t) => t.timestampSec)).toEqual([103, 140])
  expect(questions[0].timestampSec).toBe(103)
  vi.unstubAllGlobals()
})
