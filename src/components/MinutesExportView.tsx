import {
  BookOpen,
  CheckSquare,
  Download,
  FileSearch,
  FileSpreadsheet,
  FileText,
  Loader2,
  Plus,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react'
import { type MutableRefObject, useRef, useState } from 'react'
import type {
  AISettings,
  ActionItem,
  CommitteeQuestion,
  GlossaryTerm,
  Meeting,
  MeetingType,
  QuestionStatus,
  ReferenceFileRecord,
  ReviewSeverity,
  ReviewerCategory,
  ReviewerInquiry,
  ReviewerInquiryStatus,
} from '../types/meeting'
import { generateFullMeetingSummary, hasConfiguredAIKey } from '../services/aiService'
import {
  exportMeetingToExcel,
  exportMeetingToMarkdown,
  exportMeetingToWord,
  exportReviewerOpinionsToExcel,
  exportReviewerOpinionsToMarkdown,
  exportReviewerOpinionsToWord,
} from '../services/exportService'
import { generateId } from '../utils/format'
import type { MeetingAudio } from '../hooks/useMeetingAudio'
import { CasePanel } from './CasePanel'
import { CheckListPanel } from './CheckListPanel'
import { EvidenceQuote } from './EvidenceQuote'
import { MeetingAudioBar } from './MeetingAudioBar'
import { type PdfJob, ReferenceFilesPanel } from './ReferenceFilesPanel'
import type { LearnTerm } from './TranscriptText'

interface MinutesExportViewProps {
  meeting: Meeting
  meetings: Meeting[]
  audio: MeetingAudio
  pdfJob: PdfJob | null
  onPdfJobChange: (job: PdfJob | null) => void
  pdfAbortRef: MutableRefObject<AbortController | null>
  onCancelPdfJob: () => void
  onUpdateMeetingById: (id: string, updater: (prev: Meeting) => Meeting) => void
  onOpenMeeting: (id: string) => void
  onCreateNextReview: () => void
  onLearnTerm: LearnTerm
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onReferenceFileAdded: (file: ReferenceFileRecord) => void
  onReferenceFileDeleted: (id: string) => void
  onGoToLive: () => void
  onNotify: (msg: string) => void
}

const MEETING_TYPES: MeetingType[] = ['審查會議', '府內工作會議', '內部討論', '簡報說明會', '其他會議']
const REVIEWER_CATEGORIES: ReviewerCategory[] = [
  '數據矛盾',
  '法規過舊',
  '架構缺漏',
  '執行風險',
  '經費效益',
  '設計合理性',
  '一般疑問',
]
const REVIEW_SEVERITIES: ReviewSeverity[] = ['高', '中', '低']

export function MinutesExportView({
  meeting,
  meetings,
  audio,
  pdfJob,
  onPdfJobChange,
  pdfAbortRef,
  onCancelPdfJob,
  onUpdateMeetingById,
  onOpenMeeting,
  onCreateNextReview,
  onLearnTerm,
  referenceFiles,
  settings,
  glossary,
  onUpdateMeeting,
  onReferenceFileAdded,
  onReferenceFileDeleted,
  onGoToLive,
  onNotify,
}: MinutesExportViewProps) {
  const isReviewerMode = meeting.roleMode === 'reviewer'
  const inquiries = meeting.reviewerInquiries || []
  const playAt = (sec: number) => {
    if (!audio.jumpTo(sec)) onNotify('這個時間點沒有對應的錄音檔')
  }

  const [isSummarizing, setIsSummarizing] = useState(false)
  const [isExportingWord, setIsExportingWord] = useState(false)
  const [isExportingExcel, setIsExportingExcel] = useState(false)
  const [newRefTitle, setNewRefTitle] = useState('')
  const [newRefContent, setNewRefContent] = useState('')
  const [newActionTask, setNewActionTask] = useState('')
  const [newActionHorizon, setNewActionHorizon] = useState<ActionItem['horizon']>('短期')
  const refFileInput = useRef<HTMLInputElement | null>(null)

  const handleGenerateSummary = async () => {
    setIsSummarizing(true)
    try {
      const { summary, usedLocalFallback } = await generateFullMeetingSummary({
        meeting,
        settings,
        glossary,
      })
      onUpdateMeeting((prev) => ({
        ...prev,
        summary,
        updatedAt: Date.now(),
      }))
      onNotify(
        usedLocalFallback
          ? '已依據目前提問與逐字稿產出本地摘要（設定 Gemini API Key 可產出深度公部門摘要）'
          : 'AI 會議紀錄與短中長期待辦事項已統整完成！'
      )
    } catch (err) {
      onNotify(`摘要統整失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setIsSummarizing(false)
    }
  }

  const handleExportWord = async () => {
    setIsExportingWord(true)
    try {
      const opts = { landscape: settings.docxLandscape ?? true }
      if (isReviewerMode) {
        await exportReviewerOpinionsToWord(meeting, opts)
        onNotify('已匯出正式 Word (.docx) 委員審查意見單！')
      } else {
        await exportMeetingToWord(meeting, opts)
        onNotify('已匯出正式 Word (.docx) 會議紀錄暨對照表！')
      }
    } catch (err) {
      onNotify(`Word 匯出失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setIsExportingWord(false)
    }
  }

  const handleExportExcel = async () => {
    setIsExportingExcel(true)
    try {
      if (isReviewerMode) {
        await exportReviewerOpinionsToExcel(meeting)
        onNotify('已匯出 Excel (.xlsx) 委員審查意見單！')
      } else {
        await exportMeetingToExcel(meeting)
        onNotify('已匯出 Excel (.xlsx) 審查意見回覆對照表！')
      }
    } catch (err) {
      onNotify(`Excel 匯出失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setIsExportingExcel(false)
    }
  }

  const handleAddReferenceDoc = () => {
    const title = newRefTitle.trim() || `簡報／計畫書備忘 #${meeting.referenceDocs.length + 1}`
    const content = newRefContent.trim()
    if (!content) return
    onUpdateMeeting((prev) => ({
      ...prev,
      referenceDocs: [
        ...prev.referenceDocs,
        { id: generateId('ref'), title, content, addedAt: Date.now() },
      ],
      updatedAt: Date.now(),
    }))
    setNewRefTitle('')
    setNewRefContent('')
    onNotify('已加入會議參考資料（AI 分析與回覆將自動引用此內容）')
  }

  const handleImportRefTextFile = async (file: File) => {
    const text = await file.text()
    if (!text.trim()) return
    onUpdateMeeting((prev) => ({
      ...prev,
      referenceDocs: [
        ...prev.referenceDocs,
        {
          id: generateId('ref'),
          title: file.name,
          content: text.slice(0, 200_000),
          addedAt: Date.now(),
        },
      ],
      updatedAt: Date.now(),
    }))
    onNotify(`已匯入參考文字檔「${file.name}」`)
  }

  const updateQuestionField = (id: string, patch: Partial<CommitteeQuestion>) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: prev.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)),
      updatedAt: Date.now(),
    }))
  }

  const handleAddRow = () => {
    const nextNo = meeting.questions.length + 1
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: [
        ...prev.questions,
        {
          id: generateId('q'),
          orderNo: nextNo,
          timestampSec: 0,
          speaker: '審查委員',
          category: '一般意見',
          pageRef: '',
          regulationRef: '',
          questionText: '',
          teamHint: '',
          spokenReplyDraft: '',
          formalResponse: '遵照辦理。',
          revisedPage: '',
          owner: '',
          status: 'pending',
          createdAt: Date.now(),
        },
      ],
      updatedAt: Date.now(),
    }))
  }

  const updateInquiryField = (id: string, patch: Partial<ReviewerInquiry>) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      reviewerInquiries: (prev.reviewerInquiries || []).map((item) =>
        item.id === id ? { ...item, ...patch } : item
      ),
      updatedAt: Date.now(),
    }))
  }

  const handleAddInquiryRow = () => {
    const nextNo = inquiries.length + 1
    const fresh: ReviewerInquiry = {
      id: generateId('ri'),
      orderNo: nextNo,
      timestampSec: 0,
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
      reviewerInquiries: [...(prev.reviewerInquiries || []), fresh],
      updatedAt: Date.now(),
    }))
  }

  const handleAddActionItem = () => {
    if (!newActionTask.trim()) return
    const item: ActionItem = {
      id: generateId('act'),
      horizon: newActionHorizon,
      task: newActionTask.trim(),
      owner: '專案團隊',
      dueDate: '會後確認',
      done: false,
    }
    onUpdateMeeting((prev) => ({
      ...prev,
      summary: {
        ...prev.summary,
        actionItems: [...prev.summary.actionItems, item],
        updatedAt: Date.now(),
      },
      updatedAt: Date.now(),
    }))
    setNewActionTask('')
  }

  return (
    <div className="scroll-page">
      <MeetingAudioBar audio={audio} meeting={meeting} />
      <div className="page-container">
        {/* In Reviewer Mode, put PDF Upload & Pre-Meeting AI Review right at the top */}
        {isReviewerMode && (
          <ReferenceFilesPanel
            meeting={meeting}
            referenceFiles={referenceFiles}
            settings={settings}
            glossary={glossary}
            isReviewerMode={true}
            pdfJob={pdfJob}
            onPdfJobChange={onPdfJobChange}
            pdfAbortRef={pdfAbortRef}
            onCancelPdfJob={onCancelPdfJob}
            onReferenceFileAdded={onReferenceFileAdded}
            onReferenceFileDeleted={onReferenceFileDeleted}
            onUpdateMeeting={onUpdateMeeting}
            onNotify={onNotify}
            onGoToLive={onGoToLive}
          />
        )}

        {/* Export Action Header */}
        <section className="surface-card">
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h1 className="card-title">
                {isReviewerMode ? <FileSearch size={18} /> : <FileText size={18} />}
                {isReviewerMode ? '委員審查意見單與正式匯出' : '會議紀錄統整與公部門對照表匯出'}
              </h1>
              <p className="card-subtitle">
                {isReviewerMode
                  ? '可直接編輯每條審查意見與簡報單位現場回應，並離線一鍵匯出標準 Word、Excel 與 Markdown「委員審查意見單」。'
                  : '所有表格均可直接在瀏覽器內編輯，並離線一鍵輸出為標準 Word、Excel 與 Markdown 檔案。'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!isReviewerMode && (
                <button
                  id="btn-ai-summarize"
                  type="button"
                  className="btn btn-primary"
                  onClick={handleGenerateSummary}
                  disabled={isSummarizing}
                >
                  {isSummarizing ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
                  {hasConfiguredAIKey(settings) ? 'AI 一鍵統整紀錄' : '產生本地統整摘要'}
                </button>
              )}
              <button
                id="btn-export-word"
                type="button"
                className={`btn ${isReviewerMode ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => void handleExportWord()}
                disabled={isExportingWord}
              >
                {isExportingWord ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
                {isReviewerMode ? '匯出委員意見單 (.docx)' : '匯出 Word (.docx)'}
              </button>
              <button
                id="btn-export-excel"
                type="button"
                className="btn btn-secondary"
                disabled={isExportingExcel}
                onClick={() => void handleExportExcel()}
              >
                {isExportingExcel ? <Loader2 size={15} className="spin" /> : <FileSpreadsheet size={15} />}
                匯出 Excel (.xlsx)
              </button>
              <button
                id="btn-export-md"
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  if (isReviewerMode) {
                    exportReviewerOpinionsToMarkdown(meeting)
                    onNotify('已匯出 Markdown (.md) 委員審查意見單！')
                  } else {
                    exportMeetingToMarkdown(meeting)
                    onNotify('已匯出 Markdown (.md) 會議紀錄！')
                  }
                }}
              >
                <Download size={15} />
                匯出 Markdown
              </button>
            </div>
          </div>

          <div className="form-grid" style={{ marginTop: 14 }}>
            <div className="field">
              <label htmlFor="meta-project">計畫編號／案件標的</label>
              <input
                id="meta-project"
                value={meeting.projectCode}
                onChange={(e) =>
                  onUpdateMeeting((prev) => ({ ...prev, projectCode: e.target.value, updatedAt: Date.now() }))
                }
                placeholder="例：A-01 / 星河路人行環境改善"
                list="known-cases"
              />
              <datalist id="known-cases">
                {[...new Set(meetings.map((m) => m.projectCode.trim()).filter(Boolean))].map((code) => (
                  <option key={code} value={code} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label htmlFor="meta-type">會議類型</label>
              <select
                id="meta-type"
                value={meeting.meetingType}
                onChange={(e) =>
                  onUpdateMeeting((prev) => ({
                    ...prev,
                    meetingType: e.target.value as MeetingType,
                    updatedAt: Date.now(),
                  }))
                }
              >
                {MEETING_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="meta-date">會議日期</label>
              <input
                id="meta-date"
                type="date"
                value={meeting.dateStr}
                onChange={(e) =>
                  onUpdateMeeting((prev) => ({ ...prev, dateStr: e.target.value, updatedAt: Date.now() }))
                }
              />
            </div>
            <div className="field">
              <label htmlFor="meta-location">會議地點</label>
              <input
                id="meta-location"
                value={meeting.location}
                onChange={(e) =>
                  onUpdateMeeting((prev) => ({ ...prev, location: e.target.value, updatedAt: Date.now() }))
                }
                placeholder="例：國土管理署會議室 / 新北市城鄉發展局"
              />
            </div>
          </div>
        </section>

        <CasePanel
          meeting={meeting}
          meetings={meetings}
          settings={settings}
          glossary={glossary}
          onPlay={playAt}
          onUpdateMeetingById={onUpdateMeetingById}
          onOpenMeeting={onOpenMeeting}
          onCreateNext={onCreateNextReview}
          onNotify={onNotify}
        />

        {/* Official Reviewer Opinion Sheet OR Team Committee Response Table */}
        {isReviewerMode ? (
          <section className="surface-card">
            <div className="card-header">
              <div>
                <h2 className="card-title">委員審查意見單（{inquiries.length} 條）</h2>
                <p className="card-subtitle">
                  每一列皆可直接編修正式審查意見與簡報單位現場回應；匯出 Word／Excel 時將自動生成標準委員意見單表格。
                </p>
              </div>
              <button
                id="btn-add-inquiry-row"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleAddInquiryRow}
              >
                <Plus size={14} />
                新增列
              </button>
            </div>

            <div className="table-wrap">
              <table className="review-table">
                <thead>
                  <tr>
                    <th style={{ width: 50 }}>項次</th>
                    <th style={{ width: 126 }}>分類／風險</th>
                    <th style={{ width: 132 }}>頁碼／章節</th>
                    <th style={{ width: '21%' }}>書面／口頭依據</th>
                    <th style={{ width: '25%' }}>委員正式審查意見</th>
                    <th style={{ width: '22%' }}>簡報單位現場回應</th>
                    <th style={{ width: 96 }}>狀態</th>
                    <th style={{ width: 50, textAlign: 'center' }}>移除</th>
                  </tr>
                </thead>
                <tbody>
                  {inquiries.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                        尚無委員審查意見，請點上方「AI 書面預審」、於「會議現場」比對簡報，或點右上角「新增列」。
                      </td>
                    </tr>
                  ) : (
                    inquiries.map((item) => (
                      <tr key={item.id}>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'center' }}>
                          {item.orderNo}
                        </td>
                        <td>
                          <select
                            className="select-inline"
                            style={{ width: '100%', padding: '4px 6px', marginBottom: 4 }}
                            value={item.category}
                            onChange={(e) =>
                              updateInquiryField(item.id, { category: e.target.value as ReviewerCategory })
                            }
                          >
                            {REVIEWER_CATEGORIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <select
                            className="select-inline"
                            style={{ width: '100%', padding: '4px 6px', fontSize: 12 }}
                            value={item.severity}
                            onChange={(e) =>
                              updateInquiryField(item.id, { severity: e.target.value as ReviewSeverity })
                            }
                          >
                            {REVIEW_SEVERITIES.map((s) => (
                              <option key={s} value={s}>
                                風險：{s}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            className="table-input"
                            value={item.pageRef}
                            placeholder="頁碼／章節"
                            onChange={(e) => updateInquiryField(item.id, { pageRef: e.target.value })}
                          />
                        </td>
                        <td>
                          <textarea
                            className="table-textarea"
                            rows={3}
                            value={item.evidenceGap}
                            placeholder="書面與口頭之落差或疑點依據..."
                            onChange={(e) => updateInquiryField(item.id, { evidenceGap: e.target.value })}
                          />
                        </td>
                        <td>
                          <textarea
                            className="table-textarea"
                            rows={3}
                            value={item.formalComment || item.questionDraft}
                            placeholder="正式書面審查意見（供匯出意見單）..."
                            onChange={(e) => updateInquiryField(item.id, { formalComment: e.target.value })}
                          />
                        </td>
                        <td>
                          <textarea
                            className="table-textarea"
                            rows={3}
                            value={item.presenterReply}
                            placeholder="紀錄簡報單位現場回覆要點..."
                            onChange={(e) => updateInquiryField(item.id, { presenterReply: e.target.value })}
                          />
                        </td>
                        <td>
                          <select
                            className="select-inline"
                            style={{ width: '100%', padding: '5px 6px' }}
                            value={item.status}
                            onChange={(e) =>
                              updateInquiryField(item.id, { status: e.target.value as ReviewerInquiryStatus })
                            }
                          >
                            <option value="to-ask">待提出</option>
                            <option value="asked">已提出</option>
                            <option value="resolved">已獲回應</option>
                          </select>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() =>
                              onUpdateMeeting((prev) => ({
                                ...prev,
                                reviewerInquiries: (prev.reviewerInquiries || [])
                                  .filter((r) => r.id !== item.id)
                                  .map((r, idx) => ({ ...r, orderNo: idx + 1 })),
                                updatedAt: Date.now(),
                              }))
                            }
                            aria-label={`移除第 ${item.orderNo} 條委員審查意見`}
                            title="移除此列"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : (
          <section className="surface-card">
            <div className="card-header">
              <div>
                <h2 className="card-title">審查意見與辦理情形對照表（{meeting.questions.length} 項）</h2>
                <p className="card-subtitle">
                  直接點擊任一儲存格即可微調文字；匯出 Word 與 Excel 時將自動套用標準公部門表格排版。
                </p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddRow}>
                <Plus size={14} />
                新增列
              </button>
            </div>

            <div className="table-wrap">
              <table className="review-table">
                <thead>
                  <tr>
                    <th style={{ width: 52 }}>項次</th>
                    <th style={{ width: 120 }}>委員／單位</th>
                    <th style={{ width: 155 }}>頁碼／法規</th>
                    <th style={{ width: '28%' }}>審查意見摘要</th>
                    <th style={{ width: '30%' }}>辦理情形／書面回覆說明</th>
                    <th style={{ width: 110 }}>修正頁次</th>
                    <th style={{ width: 100 }}>狀態</th>
                    <th style={{ width: 52, textAlign: 'center' }}>移除</th>
                  </tr>
                </thead>
                <tbody>
                  {meeting.questions.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                        尚無委員審查意見，請點右上角「新增列」或於「會議現場」抓取提問。
                      </td>
                    </tr>
                  ) : (
                    meeting.questions.map((q) => (
                      <tr key={q.id}>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'center' }}>
                          {q.orderNo}
                        </td>
                        <td>
                          <input
                            className="table-input"
                            value={q.speaker}
                            onChange={(e) => updateQuestionField(q.id, { speaker: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="table-input"
                            value={q.pageRef}
                            placeholder="頁碼／章節"
                            onChange={(e) => updateQuestionField(q.id, { pageRef: e.target.value })}
                          />
                          <input
                            className="table-input"
                            style={{ fontSize: 12, color: 'var(--ink-muted)' }}
                            value={q.regulationRef}
                            placeholder="法規／年份"
                            onChange={(e) => updateQuestionField(q.id, { regulationRef: e.target.value })}
                          />
                        </td>
                        <td>
                          <textarea
                            className="table-textarea"
                            rows={3}
                            value={q.questionText}
                            onChange={(e) => updateQuestionField(q.id, { questionText: e.target.value })}
                          />
                        </td>
                        <td>
                          <textarea
                            className="table-textarea"
                            rows={3}
                            value={q.formalResponse}
                            placeholder="輸入書面辦理情形（例：遵照辦理。已於第 X 頁修正...）"
                            onChange={(e) => updateQuestionField(q.id, { formalResponse: e.target.value })}
                          />
                        </td>
                        <td>
                          <input
                            className="table-input"
                            value={q.revisedPage}
                            placeholder="P.X"
                            onChange={(e) => updateQuestionField(q.id, { revisedPage: e.target.value })}
                          />
                        </td>
                        <td>
                          <select
                            className="select-inline"
                            style={{ width: '100%', padding: '5px 6px' }}
                            value={q.status}
                            onChange={(e) =>
                              updateQuestionField(q.id, { status: e.target.value as QuestionStatus })
                            }
                          >
                            <option value="pending">待回覆</option>
                            <option value="answered">已回覆</option>
                            <option value="followup">會後補件</option>
                          </select>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            onClick={() =>
                              onUpdateMeeting((prev) => ({
                                ...prev,
                                questions: prev.questions
                                  .filter((item) => item.id !== q.id)
                                  .map((item, idx) => ({ ...item, orderNo: idx + 1 })),
                                updatedAt: Date.now(),
                              }))
                            }
                            aria-label={`移除第 ${q.orderNo} 項審查意見`}
                            title="移除此列"
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <CheckListPanel
          key={meeting.id}
          meeting={meeting}
          onPlay={playAt}
          onUpdateMeeting={onUpdateMeeting}
          onLearnTerm={onLearnTerm}
          onNotify={onNotify}
        />

        {/* Executive Summary & Short/Mid/Long Term Action Plan */}
        <section className="surface-card">
          <div className="card-header">
            <h2 className="card-title">會議重點摘要與短／中／長期待辦清單</h2>
          </div>

          <div className="field" style={{ marginBottom: 16 }}>
            <label htmlFor="summary-exec">高階重點摘要</label>
            <textarea
              id="summary-exec"
              rows={4}
              value={meeting.summary.executiveSummary}
              placeholder="點擊上方「AI 一鍵統整紀錄」自動生成，或直接手動編寫..."
              onChange={(e) =>
                onUpdateMeeting((prev) => ({
                  ...prev,
                  summary: { ...prev.summary, executiveSummary: e.target.value, updatedAt: Date.now() },
                  updatedAt: Date.now(),
                }))
              }
            />
          </div>

          {meeting.summary.keyDecisions.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-secondary)', marginBottom: 8 }}>
                重要決議事項
              </div>
              <ul style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 5 }}>
                {meeting.summary.keyDecisions.map((d, idx) => (
                  <li key={idx} style={{ fontSize: 14 }}>
                    {d}
                    <EvidenceQuote
                      transcript={meeting.transcript}
                      quote={meeting.summary.decisionQuotes?.[d]}
                      onPlay={playAt}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink-secondary)', marginBottom: 8 }}>
              追蹤待辦清單（立即辦理／短期／中期／長期）
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {meeting.summary.actionItems.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '9px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-canvas)',
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ padding: 2 }}
                    onClick={() =>
                      onUpdateMeeting((prev) => ({
                        ...prev,
                        summary: {
                          ...prev.summary,
                          actionItems: prev.summary.actionItems.map((a) =>
                            a.id === item.id ? { ...a, done: !a.done } : a
                          ),
                        },
                        updatedAt: Date.now(),
                      }))
                    }
                  >
                    {item.done ? (
                      <CheckSquare size={17} style={{ color: 'var(--success)' }} />
                    ) : (
                      <Square size={17} style={{ color: 'var(--ink-muted)' }} />
                    )}
                  </button>
                  <span className="cat-badge">{item.horizon}</span>
                  <span
                    style={{
                      flex: 1,
                      fontSize: 14,
                      textDecoration: item.done ? 'line-through' : 'none',
                      color: item.done ? 'var(--ink-muted)' : 'var(--ink-primary)',
                    }}
                  >
                    {item.task}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {item.owner} · {item.dueDate}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() =>
                      onUpdateMeeting((prev) => ({
                        ...prev,
                        summary: {
                          ...prev.summary,
                          actionItems: prev.summary.actionItems.filter((a) => a.id !== item.id),
                        },
                        updatedAt: Date.now(),
                      }))
                    }
                    aria-label="刪除待辦"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                className="select-inline"
                value={newActionHorizon}
                onChange={(e) => setNewActionHorizon(e.target.value as ActionItem['horizon'])}
              >
                <option value="立即辦理">立即辦理</option>
                <option value="短期">短期</option>
                <option value="中期">中期</option>
                <option value="長期">長期</option>
              </select>
              <input
                className="input-inline"
                style={{ flex: 1, minWidth: 220 }}
                value={newActionTask}
                onChange={(e) => setNewActionTask(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddActionItem()
                }}
                placeholder="新增後續追蹤待辦事項..."
              />
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddActionItem}>
                <Plus size={14} />
                加入待辦
              </button>
            </div>
          </div>
        </section>

        {/* In Team Mode, allow uploading PDF reports/slides as reference files too */}
        {!isReviewerMode && (
          <ReferenceFilesPanel
            meeting={meeting}
            referenceFiles={referenceFiles}
            settings={settings}
            glossary={glossary}
            isReviewerMode={false}
            pdfJob={pdfJob}
            onPdfJobChange={onPdfJobChange}
            pdfAbortRef={pdfAbortRef}
            onCancelPdfJob={onCancelPdfJob}
            onReferenceFileAdded={onReferenceFileAdded}
            onReferenceFileDeleted={onReferenceFileDeleted}
            onUpdateMeeting={onUpdateMeeting}
            onNotify={onNotify}
            onGoToLive={onGoToLive}
          />
        )}

        {/* Pre-meeting Reference Documents for Accurate Replies */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <BookOpen size={18} />
                事前參考資料（簡報／計畫書核心數據）
              </h2>
              <p className="card-subtitle">
                開會前把簡報重點、最新法規版本或關鍵數據貼在這裡，AI 在生成「現場口頭回覆小抄」時會優先引用，回覆更精準！
              </p>
            </div>
            <div>
              <input
                ref={refFileInput}
                type="file"
                accept=".txt,.md,.csv,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleImportRefTextFile(file)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => refFileInput.current?.click()}
              >
                <Upload size={14} />
                匯入文字檔 (.txt/.md)
              </button>
            </div>
          </div>

          {meeting.referenceDocs.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
              {meeting.referenceDocs.map((doc) => (
                <div
                  key={doc.id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-canvas)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>{doc.title}</strong>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() =>
                        onUpdateMeeting((prev) => ({
                          ...prev,
                          referenceDocs: prev.referenceDocs.filter((r) => r.id !== doc.id),
                          updatedAt: Date.now(),
                        }))
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--ink-secondary)', whiteSpace: 'pre-wrap', maxHeight: 260, overflowY: 'auto' }}>
                    {doc.content}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="form-grid">
            <div className="field full">
              <label htmlFor="ref-title">資料名稱</label>
              <input
                id="ref-title"
                value={newRefTitle}
                onChange={(e) => setNewRefTitle(e.target.value)}
                placeholder="例：期末簡報關鍵數據／最新法規版本對照"
              />
            </div>
            <div className="field full">
              <label htmlFor="ref-content">內容重點</label>
              <textarea
                id="ref-content"
                rows={3}
                value={newRefContent}
                onChange={(e) => setNewRefContent(e.target.value)}
                placeholder="貼上本案重要數據、經費、期程或前次審查修正說明..."
              />
            </div>
          </div>
          <div style={{ marginTop: 10 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleAddReferenceDoc}>
              <Plus size={14} />
              加入本會議參考庫
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
