import { FileSpreadsheet, FolderKanban, Loader2, Plus, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import { compareCaseItems, hasConfiguredAIKey } from '../services/aiService'
import { exportCaseToExcel } from '../services/exportService'
import type { AISettings, GlossaryTerm, Meeting } from '../types/meeting'
import { type CaseItem, caseItems, meetingsOfCase, patchCaseItem } from '../utils/cases'
import { EvidenceQuote } from './EvidenceQuote'

interface CasePanelProps {
  meeting: Meeting
  meetings: Meeting[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onPlay: (sec: number) => void
  onUpdateMeetingById: (id: string, updater: (prev: Meeting) => Meeting) => void
  onOpenMeeting: (id: string) => void
  onCreateNext: () => void
  onNotify: (msg: string) => void
}

/** Opinions raised in earlier reviews of the same project, and whether this meeting dealt with them. */
export function CasePanel({
  meeting,
  meetings,
  settings,
  glossary,
  onPlay,
  onUpdateMeetingById,
  onOpenMeeting,
  onCreateNext,
  onNotify,
}: CasePanelProps) {
  const [comparing, setComparing] = useState(false)
  const [showClosed, setShowClosed] = useState(false)
  const related = useMemo(() => meetingsOfCase(meetings, meeting.projectCode), [meetings, meeting.projectCode])
  const position = related.findIndex((m) => m.id === meeting.id)
  const earlier = useMemo(() => caseItems(related.slice(0, Math.max(0, position))), [related, position])
  const all = useMemo(() => caseItems(related), [related])
  const open = earlier.filter((i) => !i.closed)
  const shown = showClosed ? earlier : open

  if (!meeting.projectCode.trim()) {
    return (
      <section className="surface-card" id="case-panel">
        <h2 className="card-title">
          <FolderKanban size={18} />
          案件追蹤
        </h2>
        <p className="card-subtitle">
          在上方「計畫編號／案件標的」填入相同名稱的會議，會自動串成同一個案件，並列出先前審查尚未結案的意見。
        </p>
      </section>
    )
  }

  const setClosed = (item: CaseItem, closed: boolean) =>
    onUpdateMeetingById(item.meetingId, (prev) => patchCaseItem(prev, item, { closed }))

  const handleCompare = async () => {
    setComparing(true)
    try {
      const results = await compareCaseItems({ items: open, meeting, settings, glossary })
      const byMeeting = new Map<string, CaseItem[]>()
      for (const item of open) byMeeting.set(item.meetingId, [...(byMeeting.get(item.meetingId) || []), item])
      for (const [id, items] of byMeeting) {
        onUpdateMeetingById(id, (prev) =>
          items.reduce((m, item) => {
            const found = results.get(item.id)
            if (!found) return m
            const followUps = [...item.followUps.filter((f) => f.meetingId !== meeting.id), { ...found, meetingId: meeting.id }]
            return patchCaseItem(m, item, { followUps })
          }, prev)
        )
      }
      const count = (r: string) => [...results.values()].filter((x) => x.result === r).length
      onNotify(`比對完成：已回應 ${count('已回應')}、部分回應 ${count('部分回應')}、未提及 ${count('未提及')}。請確認後再結案。`)
    } catch (err) {
      onNotify(`比對失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setComparing(false)
    }
  }

  return (
    <section className="surface-card" id="case-panel">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <FolderKanban size={18} />
            案件追蹤：{meeting.projectCode}（第 {position + 1} 次，共 {related.length} 次會議）
          </h2>
          <p className="card-subtitle">
            先前審查還有 {open.length} 項未結案。AI 比對只是建議，是否結案由你決定。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            id="btn-compare-case"
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleCompare()}
            disabled={comparing || !open.length || !meeting.transcript.length || !hasConfiguredAIKey(settings)}
          >
            {comparing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            AI 比對本次是否已回應
          </button>
          <button
            id="btn-export-case"
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!all.length}
            onClick={() => {
              void exportCaseToExcel(meeting.projectCode, related, all).then(
                () => onNotify('已匯出全案辦理情形對照表'),
                (err) => onNotify(`匯出失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
              )
            }}
          >
            <FileSpreadsheet size={14} />
            匯出全案對照表
          </button>
          <button type="button" id="btn-next-review" className="btn btn-secondary btn-sm" onClick={onCreateNext}>
            <Plus size={14} />
            建立下一次審查
          </button>
        </div>
      </div>

      {related.length > 1 && (
        <div className="filter-pills" style={{ marginBottom: 10 }}>
          {related.map((m, i) => (
            <button
              key={m.id}
              type="button"
              className={`filter-pill ${m.id === meeting.id ? 'active' : ''}`}
              onClick={() => onOpenMeeting(m.id)}
            >
              {i + 1}. {m.dateStr} {m.title}
            </button>
          ))}
        </div>
      )}

      {earlier.length > 0 && (
        <label style={{ display: 'inline-flex', gap: 6, fontSize: 13, marginBottom: 8 }}>
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          也顯示已結案（{earlier.length - open.length}）
        </label>
      )}
      {earlier.length > 0 && !shown.length && <div className="notice-banner success">先前審查的意見都已結案。</div>}

      {shown.map((item) => {
        const follow = item.followUps.find((f) => f.meetingId === meeting.id)
        return (
          <div key={item.id} className="check-row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="check-row-meta">
                <span className="cat-badge">{item.dateStr} #{item.orderNo}</span>
                <strong>{item.speaker}</strong>
                {follow && <span className={`follow-badge ${follow.result === '已回應' ? 'done' : ''}`}>本次{follow.result}</span>}
              </div>
              <p className="transcript-text">{item.opinion}</p>
              <p style={{ margin: '4px 0', fontSize: 13, color: 'var(--ink-secondary)' }}>
                上次回應：{item.response || '（未記錄）'}
                {item.revisedPage ? `（修正頁次 ${item.revisedPage}）` : ''}
              </p>
              {follow && follow.note && <p style={{ margin: '4px 0', fontSize: 13 }}>本次：{follow.note}</p>}
              {follow && follow.result !== '未提及' && (
                <EvidenceQuote transcript={meeting.transcript} quote={follow.quote} onPlay={onPlay} />
              )}
            </div>
            <button
              type="button"
              className={`btn btn-xs ${item.closed ? 'btn-ghost' : 'btn-secondary'}`}
              onClick={() => setClosed(item, !item.closed)}
            >
              {item.closed ? '重新開啟' : '確認結案'}
            </button>
          </div>
        )
      })}
    </section>
  )
}
