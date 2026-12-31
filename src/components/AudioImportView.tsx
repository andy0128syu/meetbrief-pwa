import {
  Download,
  FileAudio,
  FolderUp,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { DEFAULT_PARTICIPANTS, db } from '../db/database'
import { replaceRecordedTranscript } from '../utils/liveMerge'
import type {
  AISettings,
  AudioSegmentRecord,
  GlossaryTerm,
  Meeting,
} from '../types/meeting'
import { downloadRecording } from '../services/exportService'
import { mergeSegments } from '../services/recordingStore'
import { hasConfiguredAIKey, transcribeAndAnalyzeAudioFile } from '../services/aiService'
import {
  SUPPORTED_AUDIO_ACCEPT,
  formatFileSize,
  formatTimecode,
  generateId,
  probeAudioDuration,
  resolveAudioMimeType,
} from '../utils/format'

interface AudioImportViewProps {
  meeting: Meeting
  audioSegments: AudioSegmentRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onCreateMeetingWithAudio: (title: string, segment: AudioSegmentRecord) => Promise<void>
  onSegmentAdded: (segment: AudioSegmentRecord) => void
  onSegmentDeleted: (segmentId: string) => void
  onNotify: (msg: string) => void
  onGoToSettings: () => void
  onOpenParticipants: (tab?: 'roster' | 'rename') => void
}

const FORMAT_LIST = ['.m4a', '.mp3', '.wav', '.ogg', '.webm', '.aac', '.flac', '.opus', '.mp4', '.mov', '.3gp', '.amr']

export function AudioImportView({
  meeting,
  audioSegments,
  settings,
  glossary,
  onUpdateMeeting,
  onCreateMeetingWithAudio,
  onSegmentAdded,
  onSegmentDeleted,
  onNotify,
  onGoToSettings,
  onOpenParticipants,
}: AudioImportViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [importMode, setImportMode] = useState<'current' | 'separate'>('current')
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [progressStage, setProgressStage] = useState('')
  const [progressPercent, setProgressPercent] = useState(0)
  const [lastError, setLastError] = useState<string | null>(null)
  const [suggestMerge, setSuggestMerge] = useState(false)
  const [mergedCount, setMergedCount] = useState<number | null>(null)

  const participants =
    meeting.participants && meeting.participants.length > 0
      ? meeting.participants
      : DEFAULT_PARTICIPANTS
  const expectedCount = meeting.expectedParticipantCount ?? participants.length

  const handleFilesSelected = async (files: FileList | File[]) => {
    const fileArr = Array.from(files)
    if (!fileArr.length) return

    for (const file of fileArr) {
      const durationSec = await probeAudioDuration(file)
      const mimeType = resolveAudioMimeType(file, file.name)
      const seg: AudioSegmentRecord = {
        id: generateId('seg'),
        meetingId: meeting.id,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
        durationSec,
        offsetSec: 0,
        createdAt: Date.now(),
        source: 'imported-file',
        blob: file,
      }

      if (importMode === 'separate') {
        const cleanTitle = file.name.replace(/\.[^.]+$/, '')
        await onCreateMeetingWithAudio(cleanTitle, seg)
      } else {
        await db.audioSegments.put(seg)
        onSegmentAdded(seg)
        if (durationSec > meeting.durationSec) {
          onUpdateMeeting((prev) => ({
            ...prev,
            durationSec: Math.max(prev.durationSec, durationSec),
            updatedAt: Date.now(),
          }))
        }
      }
    }

    onNotify(
      importMode === 'separate'
        ? `已批次匯入 ${fileArr.length} 個錄音檔並各自建立獨立會議！`
        : `已匯入 ${fileArr.length} 個錄音檔至「${meeting.title}」`
    )
  }

  const handleTranscribeSegment = async (seg: AudioSegmentRecord) => {
    if (!hasConfiguredAIKey(settings)) {
      onNotify('請先至「設定與詞庫」填入免費 Gemini API Key 或 OpenAI 相容金鑰，即可直接轉譯音檔！')
      onGoToSettings()
      return
    }

    setLastError(null)
    setProcessingId(seg.id)
    setProgressStage('準備音訊檔案...')
    setProgressPercent(8)

    try {
      let transcriptCount = 0
      const { questions, summaryPatch, warnings } = await transcribeAndAnalyzeAudioFile({
        file: seg.blob,
        fileName: seg.fileName,
        offsetSec: seg.offsetSec,
        settings,
        glossary,
        referenceDocs: meeting.referenceDocs,
        meetingTitle: meeting.title,
        participants,
        expectedParticipantCount: expectedCount,
        existingQuestions: meeting.questions,
        onProgress: (stage, pct) => {
          setProgressStage(stage)
          setProgressPercent(pct)
        },
        onTranscript: (entries, covered) => {
          transcriptCount = entries.length
          onUpdateMeeting((prev) => ({
            ...prev,
            durationSec: Math.max(prev.durationSec, seg.offsetSec + seg.durationSec),
            transcript:
              seg.source === 'imported-file'
                ? replaceRecordedTranscript(prev.transcript, [], entries)
                : replaceRecordedTranscript(
                    prev.transcript,
                    covered.map((r) => ({ ...r, endSec: Math.min(r.endSec, seg.offsetSec + seg.durationSec + 1) })),
                    entries
                  ),
            updatedAt: Date.now(),
          }))
        },
      })

      onUpdateMeeting((prev) => {
        const baseOrder = prev.questions.length
        const mergedQuestions = [
          ...prev.questions,
          ...questions.map((q, idx) => ({ ...q, orderNo: baseOrder + idx + 1 })),
        ]
        return {
          ...prev,
          questions: mergedQuestions,
          summary: {
            ...prev.summary,
            ...(summaryPatch.executiveSummary
              ? {
                  executiveSummary: [prev.summary.executiveSummary, summaryPatch.executiveSummary]
                    .filter(Boolean)
                    .join('\n'),
                }
              : {}),
            ...(summaryPatch.keyDecisions?.length
              ? {
                  keyDecisions: [...prev.summary.keyDecisions, ...summaryPatch.keyDecisions],
                  decisionQuotes: { ...prev.summary.decisionQuotes, ...summaryPatch.decisionQuotes },
                }
              : {}),
            ...(summaryPatch.policyHighlights?.length
              ? {
                  policyHighlights: [
                    ...prev.summary.policyHighlights,
                    ...summaryPatch.policyHighlights,
                  ],
                }
              : {}),
            ...(summaryPatch.actionItems?.length
              ? { actionItems: [...prev.summary.actionItems, ...summaryPatch.actionItems] }
              : {}),
            updatedAt: Date.now(),
          },
          updatedAt: Date.now(),
        }
      })

      setProgressPercent(100)
      onNotify(
        `轉譯完成！已新增 ${transcriptCount} 段逐字稿與 ${questions.length} 項委員審查意見。`
      )
      if (warnings.length > 0) setLastError(warnings.join('\n'))
      setSuggestMerge(seg.durationSec > 5 * 60)
    } catch (err) {
      const msg = `音檔轉譯失敗：${err instanceof Error ? err.message : '未知錯誤'}`
      setLastError(msg)
      onNotify(msg)
    } finally {
      setProcessingId(null)
      setProgressStage('')
      setProgressPercent(0)
    }
  }

  const oldChunks = audioSegments.filter((seg) => seg.source === 'live-chunk')

  const handleMergeChunks = async () => {
    setMergedCount(0)
    try {
      const merged = await mergeSegments(oldChunks, setMergedCount)
      downloadRecording(meeting, merged)
      try {
        await db.audioSegments.put(merged)
        onSegmentAdded(merged)
        onNotify('已合併並下載完整錄音，也可在清單中直接做 AI 完整轉譯')
      } catch {
        onNotify('已下載完整錄音，但瀏覽器空間不足，未能另存在清單中')
      }
    } catch (err) {
      setLastError(`合併錄音失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setMergedCount(null)
    }
  }

  const handleDeleteSegment = async (segId: string) => {
    await db.audioSegments.delete(segId)
    onSegmentDeleted(segId)
    onNotify('已移除本地音檔')
  }

  return (
    <div className="scroll-page">
      <div className="page-container">
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h1 className="card-title">
                <FolderUp size={18} />
                匯入各式會議錄音檔（批次轉譯與整理）
              </h1>
              <p className="card-subtitle">
                支援 iPhone 語音備忘錄 .m4a、Android 錄音、Zoom/Teams 錄影音軌及各式常見格式；搭配 Gemini API 單檔最高可直傳 2GB 長時數會議錄音。
              </p>
            </div>
            <div className="filter-pills">
              <button
                type="button"
                className={`filter-pill ${importMode === 'current' ? 'active' : ''}`}
                onClick={() => setImportMode('current')}
              >
                加入目前會議
              </button>
              <button
                type="button"
                className={`filter-pill ${importMode === 'separate' ? 'active' : ''}`}
                onClick={() => setImportMode('separate')}
              >
                每個音檔自動開新會議
              </button>
            </div>
          </div>

          <div
            className="notice-banner info"
            style={{ marginBottom: 14, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 220 }}>
              <Users size={16} style={{ flexShrink: 0 }} />
              <span>
                <strong>AI 人聲分辨已連動本場名單（預計 {expectedCount} 人）：</strong>
                {participants.map((p) => p.name).join('、')}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => onOpenParticipants('roster')}
            >
              設定與會名單／聲音特徵
            </button>
          </div>

          <input
            ref={fileInputRef}
            id="input-audio-files"
            type="file"
            accept={SUPPORTED_AUDIO_ACCEPT}
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              if (e.target.files) void handleFilesSelected(e.target.files)
              e.target.value = ''
            }}
          />

          <div
            className={`dropzone ${isDragging ? 'dragging' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragging(false)
              if (e.dataTransfer.files) void handleFilesSelected(e.dataTransfer.files)
            }}
          >
            <Upload size={32} style={{ color: 'var(--accent)', marginBottom: 8 }} />
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--ink-primary)' }}>
              拖曳錄音檔到此處，或點擊選擇多個檔案
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 4 }}>
              所有檔案均先安全保存於本機瀏覽器 IndexedDB，只有按下 AI 轉譯時才會傳送給你設定的 AI 服務
            </div>
            <div className="format-chips">
              {FORMAT_LIST.map((ext) => (
                <span key={ext} className="format-chip">
                  {ext}
                </span>
              ))}
            </div>
          </div>
        </section>

        {processingId && (
          <section className="surface-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 13.5 }}>
              <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <Loader2 size={15} className="spin" />
                {progressStage}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{progressPercent}%</span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
            </div>
          </section>
        )}

        {suggestMerge && (
          <div className="notice-banner info" style={{ alignItems: 'center' }}>
            <span style={{ flex: 1 }}>長錄音是分段轉譯的，同一個人可能出現不同名稱。</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setSuggestMerge(false)
                onOpenParticipants('rename')
              }}
            >
              檢查並統一發言人
            </button>
          </div>
        )}

        {lastError && (
          <div className="notice-banner error" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div style={{ wordBreak: 'break-word', flex: 1 }}>{lastError}</div>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ color: 'var(--danger)' }}
              onClick={() => setLastError(null)}
            >
              關閉
            </button>
          </div>
        )}

        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <FileAudio size={18} />
                本會議已儲存的錄音檔（{audioSegments.length}）
              </h2>
              <p className="card-subtitle">
                現場錄音每次從開始到結束存成一個檔案，可直接下載或送交 AI 完整轉譯。
              </p>
            </div>
            {oldChunks.length > 1 && (
              <button
                id="btn-merge-chunks"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleMergeChunks()}
                disabled={mergedCount !== null}
              >
                {mergedCount !== null ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                {mergedCount !== null
                  ? `合併中 ${mergedCount}/${oldChunks.length}`
                  : `合併 ${oldChunks.length} 段並下載`}
              </button>
            )}
          </div>

          {audioSegments.length === 0 ? (
            <div className="empty-state">
              <FileAudio size={28} />
              <h3>目前此會議尚無本地音訊檔</h3>
              <p>
                你可從上方拖曳 .m4a、.mp3、.wav 等檔案，或在「會議現場」開始錄音，結束後完整錄音會出現在這裡。
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {audioSegments.map((seg) => (
                <div key={seg.id} className="audio-segment-row">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 200, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>{seg.fileName}</div>
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <span>{seg.source === 'imported-file' ? '匯入音檔' : seg.source === 'live-chunk' ? '舊版分段' : '現場完整錄音'}</span>
                      <span>格式：{seg.mimeType}</span>
                      <span>大小：{formatFileSize(seg.sizeBytes)}</span>
                      <span>時長：{formatTimecode(seg.durationSec)}</span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleTranscribeSegment(seg)}
                      disabled={Boolean(processingId)}
                    >
                      {processingId === seg.id ? (
                        <Loader2 size={14} className="spin" />
                      ) : (
                        <Sparkles size={14} />
                      )}
                      {seg.source === 'imported-file' ? 'AI 轉譯＆抽取委員意見' : 'AI 完整轉譯'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => downloadRecording(meeting, seg)}
                    >
                      <Download size={14} />
                      下載原檔
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => handleDeleteSegment(seg.id)}
                      aria-label="刪除音檔"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
