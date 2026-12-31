import type { AudioSegmentRecord, CommitteeQuestion, Meeting, TranscriptEntry } from '../types/meeting'
import { dedupeQuestions } from './dedupe'

function mergeByTime(kept: TranscriptEntry[], added: TranscriptEntry[]): TranscriptEntry[] {
  return [...kept, ...added].sort((a, b) => a.timestampSec - b.timestampSec)
}

/** Swaps the browser's rough captions for the AI transcript of the same stretch of audio. */
export function applyLiveTranscript(
  meeting: Meeting,
  range: { startSec: number; endSec: number },
  entries: TranscriptEntry[],
  questions: CommitteeQuestion[]
): Meeting {
  // "（聽不清楚）" alone is no reason to throw away what the browser did catch
  const heard = entries.some((t) => t.text.replace(/（聽不清楚）|[\s，。、…]/g, ''))
  if (!heard) entries = []
  const kept = entries.length
    ? meeting.transcript.filter(
        (t) =>
          t.source !== 'web-speech' ||
          t.isRefined ||
          t.timestampSec < Math.floor(range.startSec) ||
          t.timestampSec >= range.endSec
      )
    : meeting.transcript
  const uniqueQuestions = dedupeQuestions(meeting.questions, questions)
  return {
    ...meeting,
    transcript: mergeByTime(kept, entries),
    questions: [
      ...meeting.questions,
      ...uniqueQuestions.map((q, i) => ({ ...q, orderNo: meeting.questions.length + i + 1 })),
    ],
    updatedAt: Date.now(),
  }
}

type RecordingRef = Pick<AudioSegmentRecord, 'id' | 'source'>

/** Lines that a new transcription of this recording would replace; typed notes are never among them. */
export function linesOfRecording(
  transcript: TranscriptEntry[],
  segment: RecordingRef,
  covered: Array<{ startSec: number; endSec: number }>,
  isOnlyRecording: boolean
): TranscriptEntry[] {
  return transcript.filter((t) => {
    if (t.source === 'manual' || !covered.some((r) => t.timestampSec >= r.startSec && t.timestampSec < r.endSec)) return false
    if (segment.source !== 'imported-file' || t.segmentId === segment.id) return true
    // Lines from before recordings were noted down
    return isOnlyRecording && !t.segmentId && t.source === 'ai-audio'
  })
}

export function replaceRecordedTranscript(
  transcript: TranscriptEntry[],
  segment: RecordingRef,
  covered: Array<{ startSec: number; endSec: number }>,
  entries: TranscriptEntry[],
  isOnlyRecording = false
): TranscriptEntry[] {
  const replaced = new Set(linesOfRecording(transcript, segment, covered, isOnlyRecording))
  return mergeByTime(
    transcript.filter((t) => !replaced.has(t)),
    entries.map((t) => ({ ...t, segmentId: segment.id }))
  )
}

/** Where a newly imported file starts: after the files imported before it. */
export function nextImportOffset(segments: AudioSegmentRecord[]): number {
  return segments
    .filter((s) => s.source === 'imported-file')
    .reduce((end, s) => Math.max(end, s.offsetSec + s.durationSec), 0)
}
