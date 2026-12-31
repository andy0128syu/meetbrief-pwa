import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Copy,
  FileSearch,
  Loader2,
  MessageSquareCheck,
  Plus,
  Trash2,
  Wand2,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type {
  AISettings,
  GlossaryTerm,
  Meeting,
  ReferenceFileRecord,
  ReviewerInquiry,
  ReviewerInquiryStatus,
} from '../types/meeting'
import { polishReviewerInquiry } from '../services/aiService'
import { formatTimecode, generateId } from '../utils/format'

interface ReviewerInquiryBoardProps {
  meeting: Meeting
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  activeAudioUrl: string | null
  onJumpAudio: (sec: number) => void
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onRunPreReview: () => Promise<void>
  isRunningPreReview: boolean
  onGoToDocs: () => void
  onNotify: (msg: string) => void
}

const NEXT_STATUS: Record<ReviewerInquiryStatus, ReviewerInquiryStatus> = {
  'to-ask': 'asked',
  asked: 'resolved',
  resolved: 'to-ask',
}

function statusDisplay(status: ReviewerInquiryStatus): { label: string; cls: string } {
  if (status === 'resolved') return { label: '已獲回應', cls: 'answered' }
  if (status === 'asked') return { label: '已提出', cls: 'asked' }
  return { label: '待提出', cls: 'pending' }
}

export function ReviewerInquiryBoard({
  meeting,
  referenceFiles,
  settings,
  glossary,
  activeAudioUrl,
  onJumpAudio,
  onUpdateMeeting,
  onRunPreReview,
  isRunningPreReview,
  onGoToDocs,
  onNotify,
}: ReviewerInquiryBoardProps) {
  const [filter, setFilter] = useState<'all' | 'to-ask' | 'asked' | 'resolved'>('all')
  const [polishingId, setPolishingId] = useState<string | null>(null)

  const inquiries = useMemo(() => meeting.reviewerInquiries || [], [meeting.reviewerInquiries])

  const counts = useMemo(() => {
    const toAsk = inquiries.filter((i) => i.status === 'to-ask').length
    const asked = inquiries.filter((i) => i.status === 'asked').length
    const resolved = inquiries.filter((i) => i.status === 'resolved').length
    return { toAsk, asked, resolved }
  }, [inquiries])

  const visible = useMemo(() => {
    if (filter === 'all') return inquiries
    return inquiries.filter((i) => i.status === filter)
  }, [inquiries, filter])

  const updateInquiry = (id: string, patch: Partial<ReviewerInquiry>) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      reviewerInquiries: (prev.reviewerInquiries || []).map((item) =>
        item.id === id ? { ...item, ...patch } : item
      ),
      updatedAt: Date.now(),
    }))
  }

  const deleteInquiry = (id: string) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      reviewerInquiries: (prev.reviewerInquiries || [])
        .filter((item) => item.id !== id)
        .map((item, idx) => ({ ...item, orderNo: idx + 1 })),
      updatedAt: Date.now(),
    }))
  }

  const handleAddManual = () => {
    const newItem: ReviewerInquiry = {
      id: generateId('ri'),
      orderNo: inquiries.length + 1,
      timestampSec: meeting.durationSec || 0,
      source: 'manual',
      category: '一般疑問',
      severity: '中',
      pageRef: '',
      evidenceGap: '',
      questionDraft: '',
      formalComment: '',
      presenterReply: '',
      status: 'to-ask',
      createdAt: Date.now(),
    }
    onUpdateMeeting((prev) => ({
      ...prev,
      reviewerInquiries: [...(prev.reviewerInquiries || []), newItem],
      updatedAt: Date.now(),
    }))
  }

  const handlePolish = async (item: ReviewerInquiry) => {
    setPolishingId(item.id)
    try {
      const res = await polishReviewerInquiry({
        inquiry: item,
        meeting,
        settings,
        glossary,
      })
      updateInquiry(item.id, {
        questionDraft: res.questionDraft,
        formalComment: item.formalComment || res.formalComment,
      })
      onNotify(
        res.usedLocalFallback
          ? '已套用委員提問模板（填入免費 Gemini Key 可進行深度語意潤飾）'
          : `已為 #${item.orderNo} 潤飾口頭提問稿與正式書面意見！`
      )
    } catch (err) {
      onNotify(`潤飾失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setPolishingId(null)
    }
  }

  const copyText = async (text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      onNotify('已複製委員提問稿到剪貼簿')
    } catch {
      onNotify('複製失敗')
    }
  }

  const totalRefCount = referenceFiles.length + meeting.referenceDocs.length

  return (
    <>
      <div className="pane-header">
        <div className="pane-title">
          委員審查提問清單
          <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-muted)' }}>
            待提出 {counts.toAsk} / 已提出 {counts.asked + counts.resolved}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div className="filter-pills">
            <button
              className={`filter-pill ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              全部 ({inquiries.length})
            </button>
            <button
              className={`filter-pill ${filter === 'to-ask' ? 'active' : ''}`}
              onClick={() => setFilter('to-ask')}
            >
              待提出 ({counts.toAsk})
            </button>
            <button
              className={`filter-pill ${filter === 'asked' ? 'active' : ''}`}
              onClick={() => setFilter('asked')}
            >
              已提出 ({counts.asked})
            </button>
            <button
              className={`filter-pill ${filter === 'resolved' ? 'active' : ''}`}
              onClick={() => setFilter('resolved')}
            >
              已獲回應 ({counts.resolved})
            </button>
          </div>
          <button
            id="btn-add-reviewer-inquiry"
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={handleAddManual}
          >
            <Plus size={13} />
            記疑點
          </button>
        </div>
      </div>

      {/* Reference Docs Quick Status Strip */}
      <div
        style={{
          padding: '8px 18px',
          background: 'var(--accent-soft)',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          fontSize: 12.5,
          color: 'var(--accent-ink)',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <FileSearch size={14} />
          已載入書面資料：<strong>{referenceFiles.length} 份 PDF 附件</strong> ＋{' '}
          <strong>{meeting.referenceDocs.length} 份文字資料</strong>
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-secondary btn-xs" onClick={onGoToDocs}>
            上傳報告書／簡報 PDF
          </button>
          <button
            type="button"
            className="btn btn-primary btn-xs"
            onClick={() => void onRunPreReview()}
            disabled={isRunningPreReview || totalRefCount === 0}
            title="開會前先請 AI 精讀上傳的報告書／簡報 PDF，預先產出初審提問清單"
          >
            {isRunningPreReview ? <Loader2 size={12} className="spin" /> : <FileSearch size={12} />}
            AI 書面預審
          </button>
        </div>
      </div>

      <div className="pane-scroll">
        {visible.length === 0 ? (
          <div className="empty-state">
            <FileSearch size={28} />
            <h3>{filter === 'to-ask' ? '所有預定提問都已提出！' : '尚無審查提問項目'}</h3>
            <p>
              你可以先點上方「上傳報告書／簡報 PDF」執行「AI 書面預審」，或在現場錄音後點擊「AI 比對報告＆產出提問」，系統將自動抓出數據矛盾、法規過舊與執行風險！
            </p>
          </div>
        ) : (
          visible.map((item) => {
            const st = statusDisplay(item.status)
            return (
              <article
                key={item.id}
                className={`question-card ${item.status === 'resolved' ? 'answered' : ''}`}
              >
                <div className="question-top">
                  <div className="question-badges">
                    <span className="order-num">#{item.orderNo}</span>
                    <span
                      className={`severity-badge sev-${item.severity === '高' ? 'high' : item.severity === '中' ? 'mid' : 'low'}`}
                    >
                      風險：{item.severity}
                    </span>
                    <span className="cat-badge">{item.category}</span>
                    <span className="ref-badge">
                      {item.source === 'pre-review'
                        ? '書面預審'
                        : item.source === 'live-cross-check'
                          ? '現場比對'
                          : '手動'}
                    </span>
                    {item.timestampSec > 0 && (
                      <button
                        type="button"
                        className={`time-chip ${activeAudioUrl ? 'clickable' : ''}`}
                        onClick={() => onJumpAudio(item.timestampSec)}
                      >
                        {formatTimecode(item.timestampSec)}
                      </button>
                    )}
                    <input
                      className="ref-badge"
                      style={{ width: 120, borderStyle: 'dashed' }}
                      value={item.pageRef}
                      placeholder="頁碼／章節"
                      onChange={(e) => updateInquiry(item.id, { pageRef: e.target.value })}
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className={`status-toggle ${st.cls}`}
                      onClick={() => updateInquiry(item.id, { status: NEXT_STATUS[item.status] })}
                      title="點擊切換狀態：待提出 → 已提出 → 已獲回應"
                    >
                      {item.status === 'resolved' ? (
                        <CheckCircle2 size={13} />
                      ) : item.status === 'asked' ? (
                        <MessageSquareCheck size={13} />
                      ) : (
                        <Circle size={13} />
                      )}
                      {st.label}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => deleteInquiry(item.id)}
                      aria-label="刪除此審查提問"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                {/* Evidence Gap / Discrepancy Callout */}
                <div className="team-hint-box" style={{ flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 700 }}>
                    <AlertTriangle size={13} />
                    書面／口頭比對依據與疑點：
                  </div>
                  <textarea
                    className="table-textarea"
                    style={{ fontSize: 13, padding: '2px 0', minHeight: 38, color: 'var(--ink-primary)' }}
                    value={item.evidenceGap}
                    placeholder="記下書面報告書頁碼與現場口頭簡報的差異或疑點依據..."
                    onChange={(e) => updateInquiry(item.id, { evidenceGap: e.target.value })}
                  />
                </div>

                {/* Spoken Question Script for Reviewer */}
                <div className="reply-draft-box">
                  <div className="reply-draft-label">
                    <span>輪到我發言：條列式口頭提問稿（可直接照唸）</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => copyText(item.questionDraft)}
                        disabled={!item.questionDraft}
                      >
                        <Copy size={12} />
                        複製
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => handlePolish(item)}
                        disabled={polishingId === item.id}
                      >
                        {polishingId === item.id ? (
                          <Loader2 size={12} className="spin" />
                        ) : (
                          <Wand2 size={12} />
                        )}
                        AI 潤飾提問稿
                      </button>
                    </div>
                  </div>
                  <textarea
                    className="reply-draft-textarea"
                    value={item.questionDraft}
                    placeholder="輸入你想向簡報單位提出的疑問，或點擊右上角「AI 潤飾提問稿」..."
                    onChange={(e) => updateInquiry(item.id, { questionDraft: e.target.value })}
                  />
                </div>

                {/* Presenter's Live Reply Recording Slot */}
                <div
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px dashed var(--border-strong)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '8px 11px',
                  }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--success)', marginBottom: 4 }}>
                    簡報單位現場回應紀錄（匯出委員意見單時將一併附上）
                  </div>
                  <textarea
                    className="table-textarea"
                    style={{ fontSize: 13, padding: 0, minHeight: 34 }}
                    value={item.presenterReply}
                    placeholder="提問後可在此簡記廠商或簡報單位現場如何回應..."
                    onChange={(e) => updateInquiry(item.id, { presenterReply: e.target.value })}
                  />
                </div>
              </article>
            )
          })
        )}
      </div>
    </>
  )
}
