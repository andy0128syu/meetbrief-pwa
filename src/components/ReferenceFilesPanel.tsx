import {
  Download,
  FileSearch,
  FileText,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { type MutableRefObject, useRef, useState } from 'react'
import { db } from '../db/database'
import type {
  AISettings,
  GlossaryTerm,
  Meeting,
  ReferenceDocKind,
  ReferenceFileRecord,
} from '../types/meeting'
import { digestReferenceFile, hasConfiguredAIKey, runPreMeetingPDFReview } from '../services/aiService'
import { isAbortError } from '../services/geminiClient'
import { dedupeReviewerInquiries } from '../utils/dedupe'
import { formatFileSize, generateId } from '../utils/format'

export interface PdfJob {
  meetingId: string
  kind: 'pre-review' | 'digest'
  fileId?: string
  stage: string
  percent: number
}

interface ReferenceFilesPanelProps {
  meeting: Meeting
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  isReviewerMode: boolean
  pdfJob: PdfJob | null
  onPdfJobChange: (job: PdfJob | null) => void
  pdfAbortRef: MutableRefObject<AbortController | null>
  onCancelPdfJob: () => void
  onReferenceFileAdded: (file: ReferenceFileRecord) => void
  onReferenceFileDeleted: (id: string) => void
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onNotify: (msg: string) => void
  onGoToLive?: () => void
}

const DOC_KINDS: ReferenceDocKind[] = ['報告書', '簡報', '法規／附錄', '其他資料']

export function ReferenceFilesPanel({
  meeting,
  referenceFiles,
  settings,
  glossary,
  isReviewerMode,
  pdfJob,
  onPdfJobChange,
  pdfAbortRef,
  onCancelPdfJob,
  onReferenceFileAdded,
  onReferenceFileDeleted,
  onUpdateMeeting,
  onNotify,
  onGoToLive,
}: ReferenceFilesPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [docKind, setDocKind] = useState<ReferenceDocKind>('報告書')
  const [isDragging, setIsDragging] = useState(false)
  const [auditError, setAuditError] = useState<string | null>(null)

  const isAuditing = pdfJob?.kind === 'pre-review'
  const digestingId = pdfJob?.kind === 'digest' ? (pdfJob.fileId ?? null) : null
  const isAnyPdfBusy = pdfJob !== null

  const handleFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files)
    if (!arr.length) return
    let added = 0
    for (const f of arr) {
      const lower = f.name.toLowerCase()
      const isTextLike = /\.(txt|md|csv|json)$/.test(lower)
      if (isTextLike) {
        const text = await f.text()
        if (text.trim()) {
          onUpdateMeeting((prev) => ({
            ...prev,
            referenceDocs: [
              ...prev.referenceDocs,
              {
                id: generateId('ref'),
                title: `[${docKind}] ${f.name}`,
                content: text.slice(0, 200_000),
                addedAt: Date.now(),
              },
            ],
            updatedAt: Date.now(),
          }))
          added += 1
        }
        continue
      }

      const mime = f.type || (lower.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream')
      const record: ReferenceFileRecord = {
        id: generateId('rf'),
        meetingId: meeting.id,
        fileName: f.name,
        mimeType: mime,
        docKind,
        sizeBytes: f.size,
        createdAt: Date.now(),
        blob: f,
      }
      await db.referenceFiles.put(record)
      onReferenceFileAdded(record)
      added += 1
    }
    if (added > 0) {
      onNotify(`已上傳 ${added} 份書面參考檔案（存於本機 IndexedDB）`)
    }
  }

  const handlePreReview = async () => {
    if (isAnyPdfBusy) return
    setAuditError(null)
    const controller = new AbortController()
    pdfAbortRef.current = controller
    const meetingId = meeting.id
    onPdfJobChange({ meetingId, kind: 'pre-review', stage: '準備書面報告書與簡報資料...', percent: 10 })
    try {
      const { inquiries, usedLocalFallback } = await runPreMeetingPDFReview({
        meeting,
        referenceFiles,
        settings,
        glossary,
        signal: controller.signal,
        onProgress: (stage, pct) => {
          onPdfJobChange({ meetingId, kind: 'pre-review', stage, percent: pct })
        },
      })

      let addedCount = 0
      onUpdateMeeting((prev) => {
        const existing = prev.reviewerInquiries || []
        const fresh = dedupeReviewerInquiries(existing, inquiries)
        addedCount = fresh.length
        const merged = [
          ...existing,
          ...fresh.map((item, idx) => ({ ...item, orderNo: existing.length + idx + 1 })),
        ]
        return {
          ...prev,
          roleMode: 'reviewer',
          reviewerInquiries: merged,
          updatedAt: Date.now(),
        }
      })

      onNotify(
        usedLocalFallback
          ? `已建立 ${addedCount} 項本地初審檢核項目（填入免費 Gemini API Key 即可精讀整份 PDF 報告書抓漏）`
          : `AI 書面預審完成！已產出 ${addedCount} 條初審提問與頁碼依據。`
      )
      if (onGoToLive) onGoToLive()
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('已取消書面預審')
      } else {
        const msg = err instanceof Error ? err.message : '書面預審失敗'
        setAuditError(msg)
        onNotify(msg)
      }
    } finally {
      if (pdfAbortRef.current === controller) pdfAbortRef.current = null
      onPdfJobChange(null)
    }
  }

  const digestOf = (id: string) => meeting.referenceDocs.find((d) => d.sourceFileId === id)
  const canDigest = settings.provider === 'gemini' && hasConfiguredAIKey(settings)
  const undigested = referenceFiles.filter((rf) => !digestOf(rf.id)).length

  const handleDigest = async (rf: ReferenceFileRecord) => {
    if (isAnyPdfBusy) return
    if (!canDigest) {
      onNotify('擷取 PDF 重點需要 Gemini API Key，請先到「設定與詞庫」填入')
      return
    }
    setAuditError(null)
    const controller = new AbortController()
    pdfAbortRef.current = controller
    const meetingId = meeting.id
    onPdfJobChange({ meetingId, kind: 'digest', fileId: rf.id, stage: `讀取「${rf.fileName}」...`, percent: 10 })
    try {
      const { content, pages, incomplete } = await digestReferenceFile({
        file: rf,
        settings,
        glossary,
        signal: controller.signal,
        onProgress: (stage, pct) => {
          onPdfJobChange({ meetingId, kind: 'digest', fileId: rf.id, stage, percent: pct })
        },
      })
      onUpdateMeeting((prev) => ({
        ...prev,
        referenceDocs: [
          ...prev.referenceDocs.filter((d) => d.sourceFileId !== rf.id),
          {
            id: generateId('ref'),
            title: `[${rf.docKind}] ${rf.fileName}`,
            content,
            addedAt: Date.now(),
            sourceFileId: rf.id,
          },
        ],
        updatedAt: Date.now(),
      }))
      onNotify(`已擷取 ${pages} 頁重點，之後的回覆小抄會引用並標示頁碼`)
      if (incomplete) setAuditError(`「${rf.fileName}」只讀到部分頁面（共 ${pages} 頁有內容），可稍後按「重新擷取」。`)
    } catch (err) {
      if (isAbortError(err)) {
        onNotify('已取消 PDF 擷取重點')
      } else {
        setAuditError(err instanceof Error ? err.message : '擷取 PDF 重點失敗')
      }
    } finally {
      if (pdfAbortRef.current === controller) pdfAbortRef.current = null
      onPdfJobChange(null)
    }
  }

  const handleDownload = (rf: ReferenceFileRecord) => {
    const url = URL.createObjectURL(rf.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = rf.fileName
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleDelete = async (id: string) => {
    await db.referenceFiles.delete(id)
    onReferenceFileDeleted(id)
    onUpdateMeeting((prev) => ({
      ...prev,
      referenceDocs: prev.referenceDocs.filter((d) => d.sourceFileId !== id),
      updatedAt: Date.now(),
    }))
    onNotify('已移除此書面參考檔案')
  }

  return (
    <section className="surface-card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <FileSearch size={18} />
            {isReviewerMode
              ? '書面審查資料夾（PDF 報告書／簡報 ＋ 會前 AI 預審）'
              : '書面參考檔案（PDF 報告書／簡報／文字檔）'}
          </h2>
          <p className="card-subtitle">
            {isReviewerMode
              ? '上傳廠商提送的報告書 PDF 或簡報 PDF，會前即可點「AI 書面預審」先列出初審提問，開會中更可與現場口頭簡報即時交叉比對抓漏！'
              : '上傳計畫書或簡報 PDF 後按「擷取重點」，回覆小抄就會引用內容並標示頁碼。檔案保存在本機；只有按下擷取或預審時，才會傳送給 Gemini。'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <select
            aria-label="檔案類型"
            className="select-inline"
            value={docKind}
            onChange={(e) => setDocKind(e.target.value as ReferenceDocKind)}
          >
            {DOC_KINDS.map((k) => (
              <option key={k} value={k}>
                歸類：{k}
              </option>
            ))}
          </select>

          <button
            id="btn-run-pdf-prereview"
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handlePreReview()}
            disabled={isAnyPdfBusy || (referenceFiles.length === 0 && meeting.referenceDocs.length === 0)}
          >
            {isAuditing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            {hasConfiguredAIKey(settings) ? 'AI 書面預審（生成初審提問）' : '建立本地預審清單'}
          </button>
        </div>
      </div>

      <input
        ref={inputRef}
        id="input-reference-pdfs"
        type="file"
        accept=".pdf,.txt,.md,.csv,.json,application/pdf"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) void handleFiles(e.target.files)
          e.target.value = ''
        }}
      />

      <div
        className={`dropzone ${isDragging ? 'dragging' : ''}`}
        style={{ padding: '22px 18px', marginBottom: 14 }}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragging(true)
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragging(false)
          if (e.dataTransfer.files) void handleFiles(e.dataTransfer.files)
        }}
      >
        <Upload size={24} style={{ color: 'var(--accent)', marginBottom: 6 }} />
        <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--ink-primary)' }}>
          拖曳 PDF 報告書／簡報到此處，或點擊選擇檔案（支援同時上傳多份）
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
          支援 .pdf（Gemini 原生讀取圖表與頁碼，最高 2GB，同一工作階段會自動沿用雲端快取）與 .txt / .md / .csv 文字檔
        </div>
      </div>

      {pdfJob && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 13 }}>
            <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Loader2 size={14} className="spin" />
              {pdfJob.meetingId !== meeting.id && '另一場會議：'}
              {pdfJob.stage}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{pdfJob.percent}%</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                style={{ color: 'var(--danger)' }}
                onClick={onCancelPdfJob}
              >
                <X size={13} />
                取消
              </button>
            </div>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pdfJob.percent}%` }} />
          </div>
        </div>
      )}

      {auditError && (
        <div
          className="notice-banner error"
          style={{ marginBottom: 14, justifyContent: 'space-between', alignItems: 'flex-start' }}
        >
          <div style={{ flex: 1, wordBreak: 'break-word' }}>{auditError}</div>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            style={{ color: 'var(--danger)' }}
            onClick={() => setAuditError(null)}
          >
            關閉
          </button>
        </div>
      )}

      {!isReviewerMode && undigested > 0 && (
        <div className="notice-banner warning" style={{ marginBottom: 14 }}>
          有 {undigested} 份 PDF 尚未擷取重點，AI 回覆目前不會參考這些檔案。
        </div>
      )}

      {referenceFiles.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {referenceFiles.map((rf) => (
            <div key={rf.id} className="audio-segment-row" style={{ padding: '10px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 180, flex: 1 }}>
                <FileText size={18} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>{rf.fileName}</div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', gap: 8 }}>
                    <span className="cat-badge">{rf.docKind}</span>
                    <span>{formatFileSize(rf.sizeBytes)}</span>
                    {digestOf(rf.id) && <span>已擷取重點</span>}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => void handleDigest(rf)}
                  disabled={isAnyPdfBusy}
                >
                  {digestingId === rf.id ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                  {digestOf(rf.id) ? '重新擷取' : '擷取重點'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => handleDownload(rf)}
                >
                  <Download size={13} />
                  下載
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => void handleDelete(rf.id)}
                  disabled={digestingId === rf.id}
                  aria-label={`移除 ${rf.fileName}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
