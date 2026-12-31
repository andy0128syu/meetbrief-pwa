import { CheckCircle2, Circle, Copy, Lightbulb, Loader2, Trash2, Wand2 } from 'lucide-react'
import { memo } from 'react'
import type { CommitteeQuestion, TranscriptEntry } from '../types/meeting'
import { formatTimecode } from '../utils/format'
import { EvidenceQuote } from './EvidenceQuote'

export interface QuestionActions {
  jump: (sec: number) => void
  updateQuestion: (id: string, patch: Partial<CommitteeQuestion>) => void
  deleteQuestion: (id: string) => void
  copy: (text: string) => void
  generateReply: (question: CommitteeQuestion) => void
}

interface QuestionCardProps {
  question: CommitteeQuestion
  evidenceEntry?: TranscriptEntry | null
  playable: boolean
  isGenerating: boolean
  /** Must keep its identity, or every card renders again. */
  actions: QuestionActions
}

export const QuestionCard = memo(function QuestionCard({
  question: q,
  evidenceEntry,
  playable,
  isGenerating,
  actions,
}: QuestionCardProps) {
  const isAnswered = q.status === 'answered'
  return (
    <article
      className={`question-card ${isAnswered ? 'answered' : ''}`}
    >
      <div className="question-top">
        <div className="question-badges">
          <span className="order-num">#{q.orderNo}</span>
          <span className="cat-badge">{q.category}</span>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-secondary)' }}>
            {q.speaker}
          </span>
          <button
            type="button"
            className={`time-chip ${playable ? 'clickable' : ''}`}
            onClick={() => actions.jump(q.timestampSec)}
          >
            {formatTimecode(q.timestampSec)}
          </button>
          {q.pageRef && <span className="ref-badge">{q.pageRef}</span>}
          {q.regulationRef && <span className="ref-badge">{q.regulationRef}</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`status-toggle ${isAnswered ? 'answered' : 'pending'}`}
            onClick={() =>
              actions.updateQuestion(q.id, { status: isAnswered ? 'pending' : 'answered' })
            }
          >
            {isAnswered ? <CheckCircle2 size={13} /> : <Circle size={13} />}
            {isAnswered ? '已回覆' : '待回覆'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => actions.deleteQuestion(q.id)}
            aria-label="刪除此提問"
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      <textarea
        className="table-textarea"
        style={{ fontWeight: 500, fontSize: 14.5, padding: '2px 4px', minHeight: 46 }}
        value={q.questionText}
        placeholder="輸入委員或長官的提問／審查意見..."
        onChange={(e) => actions.updateQuestion(q.id, { questionText: e.target.value })}
      />

      <EvidenceQuote
        resolvedEntry={evidenceEntry}
        quote={q.sourceQuote}
        nearSec={q.timestampSec}
        onPlay={actions.jump}
      />

      {q.teamHint && (
        <div className="team-hint-box">
          <Lightbulb size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>團隊旁白線索：</strong>
            {q.teamHint}
          </div>
        </div>
      )}

      <div className="reply-draft-box">
        <div className="reply-draft-label">
          <span>現場口頭回覆小抄（可直接起立朗讀）</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => actions.copy(q.spokenReplyDraft)}
              disabled={!q.spokenReplyDraft}
            >
              <Copy size={12} />
              複製
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => actions.generateReply(q)}
              disabled={isGenerating}
            >
              {isGenerating ? (
                <Loader2 size={12} className="spin" />
              ) : (
                <Wand2 size={12} />
              )}
              {q.spokenReplyDraft ? '重新生成' : '生成回覆要點'}
            </button>
          </div>
        </div>
        <textarea
          className="reply-draft-textarea"
          value={q.spokenReplyDraft}
          placeholder="點擊右上角「生成回覆要點」，系統將依據簡報參考資料與團隊旁白線索產生得體的口頭回應..."
          onChange={(e) => actions.updateQuestion(q.id, { spokenReplyDraft: e.target.value })}
        />
      </div>
    </article>
  )
})
