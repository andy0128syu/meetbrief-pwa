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

/** A full transcription of a live recording replaces the captions made during it; typed notes stay. */
export function replaceRecordedTranscript(
  transcript: TranscriptEntry[],
  range: { startSec: number; endSec: number },
  entries: TranscriptEntry[]
): TranscriptEntry[] {
  const reached = entries.reduce((max, t) => Math.max(max, t.timestampSec), range.startSec)
  // Never drop captions beyond the point the new transcript actually reached
  const end = Math.min(range.endSec, reached)
  return mergeByTime(
    transcript.filter((t) => t.source === 'manual' || t.timestampSec < range.startSec || t.timestampSec > end),
    entries
  )
}
