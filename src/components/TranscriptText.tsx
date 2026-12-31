import { Pencil } from 'lucide-react'
import { useState } from 'react'
import type { Meeting, TranscriptEntry } from '../types/meeting'
import { correctMeeting, countOccurrences, suggestCorrection } from '../utils/correction'

export type LearnTerm = (wrong: string, right: string, automatic: boolean) => void

interface TranscriptTextProps {
  entry: TranscriptEntry
  getMeeting: () => Meeting
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onLearnTerm: LearnTerm
  onNotify: (msg: string) => void
}

/** Transcript line that can be corrected in place; a corrected term can be remembered for next time. */
export function TranscriptText({ entry, getMeeting, onUpdateMeeting, onLearnTerm, onNotify }: TranscriptTextProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const [fix, setFix] = useState<{ wrong: string; right: string } | null>(null)

  const save = () => {
    const text = (draft ?? '').trim()
    setDraft(null)
    if (!text || text === entry.text) return
    setFix(suggestCorrection(entry.text, text))
    onUpdateMeeting((prev) => ({
      ...prev,
      transcript: prev.transcript.map((t) => (t.id === entry.id ? { ...t, text, isRefined: true, isEdited: true } : t)),
      updatedAt: Date.now(),
    }))
  }

  const remember = (automatic: boolean) => {
    if (!fix) return
    const wrong = fix.wrong.trim()
    const right = fix.right.trim()
    if (wrong.length < 2 || !right || wrong === right) {
      onNotify('誤辨字至少要 2 個字，且不能與正確用詞相同')
      return
    }
    onLearnTerm(wrong, right, automatic)
    if (automatic) onUpdateMeeting((prev) => correctMeeting(prev, wrong, right))
    setFix(null)
  }

  if (draft !== null) {
    return (
      <div>
        <textarea
          aria-label="修改逐字稿"
          className="table-textarea"
          autoFocus
          rows={3}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
          <button type="button" className="btn btn-primary btn-xs" onClick={save}>儲存</button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setDraft(null)}>取消</button>
        </div>
      </div>
    )
  }

  const others = fix ? countOccurrences(getMeeting(), fix.wrong.trim()) : 0
  return (
    <div>
      <p className="transcript-text">
        {entry.text}
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={() => {
            setFix(null)
            setDraft(entry.text)
          }}
          aria-label="修改此段逐字稿"
          title="修改文字"
        >
          <Pencil size={12} />
        </button>
      </p>
      {fix && (
        <div className="correction-box">
          <span>以後也這樣修正嗎？</span>
          <input
            aria-label="誤辨字"
            className="input-inline"
            value={fix.wrong}
            onChange={(e) => setFix({ ...fix, wrong: e.target.value })}
          />
          →
          <input
            aria-label="正確用詞"
            className="input-inline"
            value={fix.right}
            onChange={(e) => setFix({ ...fix, right: e.target.value })}
          />
          <button type="button" className="btn btn-primary btn-xs" onClick={() => remember(true)}>
            加入詞庫自動修正{others > 0 ? `（本場另有 ${others} 處）` : ''}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            title="誤辨字本身也是常用詞時選這個，只提醒 AI 依上下文判斷"
            onClick={() => remember(false)}
          >
            只提醒 AI
          </button>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setFix(null)}>不用</button>
        </div>
      )}
    </div>
  )
}
