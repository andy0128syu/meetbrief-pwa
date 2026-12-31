import { AlertTriangle, Play } from 'lucide-react'
import type { TranscriptEntry } from '../types/meeting'
import { locateQuote } from '../utils/evidence'
import { formatTimecode } from '../utils/format'

/** The words an AI statement rests on, playable; or a warning that nobody was heard saying them. */
export function EvidenceQuote({
  transcript,
  resolvedEntry,
  quote,
  nearSec,
  onPlay,
}: {
  transcript?: TranscriptEntry[]
  /** Optional pre-resolved entry so memoised cards do not re-render on every new caption. */
  resolvedEntry?: TranscriptEntry | null
  /** Undefined for items written by hand, which need no evidence. */
  quote: string | undefined
  nearSec?: number
  onPlay: (sec: number) => void
}) {
  if (quote === undefined) return null
  const entry =
    resolvedEntry !== undefined
      ? resolvedEntry
      : transcript
        ? locateQuote(transcript, quote, nearSec)
        : null
  if (!entry) {
    return (
      <div className="evidence-quote missing">
        <AlertTriangle size={13} />
        待確認：逐字稿中找不到對應的原話
      </div>
    )
  }
  return (
    <div className="evidence-quote">
      <button type="button" className="time-chip clickable" onClick={() => onPlay(entry.timestampSec)} title="播放這段錄音">
        <Play size={11} /> {formatTimecode(entry.timestampSec)}
      </button>
      <span>
        {entry.speaker}：「{quote}」
      </span>
    </div>
  )
}
