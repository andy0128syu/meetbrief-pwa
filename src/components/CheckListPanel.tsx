import { ClipboardCheck, Play, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Meeting } from '../types/meeting'
import { CHECK_KINDS, type CheckKind, buildCheckList } from '../utils/checkList'
import { formatTimecode } from '../utils/format'
import { type LearnTerm, TranscriptText } from './TranscriptText'

interface CheckListPanelProps {
  meeting: Meeting
  onPlay: (sec: number) => void
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onLearnTerm: LearnTerm
  onNotify: (msg: string) => void
}

const PAGE = 20

export function CheckListPanel({ meeting, onPlay, onUpdateMeeting, onLearnTerm, onNotify }: CheckListPanelProps) {
  const { transcript, questions, summary, referenceDocs } = meeting
  const items = useMemo(
    () => buildCheckList({ ...meeting, transcript, questions, summary, referenceDocs }),
    // Only recompute when content inspected by buildCheckList actually changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transcript, questions, summary, referenceDocs]
  )
  const transcriptById = useMemo(
    () => new Map(transcript.map((t) => [t.id, t])),
    [transcript]
  )
  const [kind, setKind] = useState<CheckKind | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const checked = new Set(meeting.checkedKeys || [])
  const open = items.filter((i) => !checked.has(i.key))
  const present = CHECK_KINDS.filter((k) => open.some((i) => i.kind === k))
  const active = kind && present.includes(kind) ? kind : present[0]
  const shown = open.filter((i) => i.kind === active)

  const setChecked = (update: (keys: string[]) => string[]) =>
    onUpdateMeeting((prev) => ({ ...prev, checkedKeys: update(prev.checkedKeys || []), updatedAt: Date.now() }))

  return (
    <section className="surface-card" id="check-list">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <ClipboardCheck size={18} />
            需要複查（剩 {open.length} 項）
          </h2>
          <p className="card-subtitle">
            送出前請對照錄音或原始文件。程式只能找出可能有問題的地方，沒有列出不代表一定正確。
          </p>
        </div>
        {checked.size > 0 && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setChecked(() => [])}>
            <RotateCcw size={14} />
            全部重新檢查
          </button>
        )}
      </div>

      {items.length === 0 && <p className="card-subtitle">目前沒有需要複查的數字、頁碼或法規年份。</p>}
      {items.length > 0 && open.length === 0 && <div className="notice-banner success">全部項目都已核對。</div>}
      {present.length > 0 && (
        <div className="filter-pills" style={{ marginBottom: 10 }}>
          {present.map((k) => (
            <button
              key={k}
              type="button"
              className={`filter-pill ${k === active ? 'active' : ''}`}
              onClick={() => {
                setKind(k)
                setLimit(PAGE)
              }}
            >
              {k}（{open.filter((i) => i.kind === k).length}）
            </button>
          ))}
        </div>
      )}

      {shown.slice(0, limit).map((item) => {
        const entry = item.entryId ? transcriptById.get(item.entryId) : undefined
        return (
          <div key={item.key} className="check-row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="check-row-meta">
                {item.timestampSec !== null && (
                  <button type="button" className="time-chip clickable" onClick={() => onPlay(item.timestampSec!)} title="播放這段錄音">
                    <Play size={11} /> {formatTimecode(item.timestampSec)}
                  </button>
                )}
                <strong>{item.where}</strong>
                <span>{item.detail}</span>
              </div>
              {entry ? (
                <TranscriptText
                  entry={entry}
                  getMeeting={() => meeting}
                  onUpdateMeeting={onUpdateMeeting}
                  onLearnTerm={onLearnTerm}
                  onNotify={onNotify}
                />
              ) : (
                <p className="transcript-text">{item.text}</p>
              )}
            </div>
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => setChecked((keys) => [...keys, item.key])}>
              已核對
            </button>
          </div>
        )
      })}
      {shown.length > limit && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLimit(limit + PAGE)}>
          再顯示 {Math.min(PAGE, shown.length - limit)} 項
        </button>
      )}
    </section>
  )
}
