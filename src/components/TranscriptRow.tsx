import { MessageSquarePlus, Trash2 } from 'lucide-react'
import { memo } from 'react'
import type { Meeting, TranscriptEntry } from '../types/meeting'
import { formatTimecode } from '../utils/format'
import { type LearnTerm, TranscriptText } from './TranscriptText'

export interface TranscriptActions {
  promote: (entry: TranscriptEntry) => void
  jump: (sec: number) => void
  getMeeting: () => Meeting
  update: (updater: (prev: Meeting) => Meeting) => void
  learn: LearnTerm
  notify: (msg: string) => void
}

interface TranscriptRowProps {
  entry: TranscriptEntry
  isReviewerMode: boolean
  playable: boolean
  isCurrentPlayback?: boolean
  /** Must keep its identity, or every row renders again. */
  actions: TranscriptActions
}

const TAG: Partial<Record<TranscriptEntry['role'], string>> = {
  審查委員: 'committee',
  '主席／長官': 'committee',
  團隊旁白: 'whisper',
  我方團隊: 'team',
}

/** Memoised: a long meeting has over a thousand rows, and the page updates every second while recording. */
export const TranscriptRow = memo(function TranscriptRow({
  entry,
  isReviewerMode,
  playable,
  isCurrentPlayback,
  actions,
}: TranscriptRowProps) {
  return (
    <article
      className={`transcript-card ${entry.role === '團隊旁白' ? 'role-whisper' : ''} ${
        isCurrentPlayback ? 'current-playback' : ''
      }`}
    >
      <div className="transcript-meta">
        <div className="transcript-meta-left">
          <button
            type="button"
            className={`time-chip ${playable ? 'clickable' : ''}`}
            onClick={() => actions.jump(entry.timestampSec)}
            title={playable ? '點擊跳轉音檔播放此時間點' : '發言時間點'}
          >
            {formatTimecode(entry.timestampSec)}
          </button>
          <span className={`role-tag ${TAG[entry.role] ?? ''}`}>
            {entry.speaker} · {entry.role}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => actions.promote(entry)}
            title={
              isReviewerMode
                ? '將此段簡報內容標記為疑點並加入右側委員審查提問清單'
                : '將此段發言直接加入右側委員提問追蹤板'
            }
          >
            <MessageSquarePlus size={13} />
            {isReviewerMode ? '標記疑點提問' : '轉為提問'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() =>
              actions.update((prev) => ({
                ...prev,
                transcript: prev.transcript.filter((t) => t.id !== entry.id),
                updatedAt: Date.now(),
              }))
            }
            aria-label="移除此段逐字稿"
            title="移除此段逐字稿"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
      <TranscriptText
        entry={entry}
        getMeeting={actions.getMeeting}
        onUpdateMeeting={actions.update}
        onLearnTerm={actions.learn}
        onNotify={actions.notify}
      />
    </article>
  )
})
