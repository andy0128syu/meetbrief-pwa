import type { CommitteeQuestion, Meeting, TranscriptEntry } from '../types/meeting'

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
  return {
    ...meeting,
    transcript: mergeByTime(kept, entries),
    questions: [
      ...meeting.questions,
      ...questions.map((q, i) => ({ ...q, orderNo: meeting.questions.length + i + 1 })),
    ],
    updatedAt: Date.now(),
  }
}

/** A transcription of the recording replaces the captions in the stretches it covers; typed notes stay. */
export function replaceRecordedTranscript(
  transcript: TranscriptEntry[],
  covered: Array<{ startSec: number; endSec: number }>,
  entries: TranscriptEntry[]
): TranscriptEntry[] {
  return mergeByTime(
    transcript.filter(
      (t) => t.source === 'manual' || !covered.some((r) => t.timestampSec >= r.startSec && t.timestampSec < r.endSec)
    ),
    entries
  )
}
