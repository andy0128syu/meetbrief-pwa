import {
  CheckCircle2,
  FileAudio,
  FileSearch,
  Loader2,
  Mic,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Square,
  Users,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_PARTICIPANTS } from '../db/database'
import type {
  AISettings,
  AudioSegmentRecord,
  CommitteeQuestion,
  GlossaryTerm,
  Meeting,
  ReferenceFileRecord,
  ReviewerInquiry,
  SpeakerRole,
  TranscriptEntry,
} from '../types/meeting'
import type { LiveStatus } from '../services/liveTranscriber'
import type { LiveRecorder } from '../hooks/useLiveRecorder'
import {
  crossCheckLivePresentationForReviewer,
  extractQuestionsFromLiveTranscript,
  generateSpokenReplyForQuestion,
  hasConfiguredAIKey,
  runPreMeetingPDFReview,
} from '../services/aiService'
import { applyGlossaryCorrections, formatTimecode, generateId } from '../utils/format'
import { useMeetingAudio } from '../hooks/useMeetingAudio'
import { MeetingAudioBar } from './MeetingAudioBar'
import { type QuestionActions, QuestionCard } from './QuestionCard'
import { type TranscriptActions, TranscriptRow } from './TranscriptRow'
import type { LearnTerm } from './TranscriptText'
import { LevelMeter } from './RecordingBar'
import { ReviewerInquiryBoard } from './ReviewerInquiryBoard'

interface LiveStudioViewProps {
  meeting: Meeting
  audioSegments: AudioSegmentRecord[]
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  recorder: LiveRecorder
  speakerName: string
  speakerRole: SpeakerRole
  onSpeakerChange: (name: string, role: SpeakerRole) => void
  onStartRecording: () => void
  liveAI: boolean
  liveStatus: LiveStatus
  onToggleLiveAI: () => void
  onLearnTerm: LearnTerm
  onNotify: (msg: string) => void
  onGoToImport: () => void
  onGoToDocs: () => void
  onOpenParticipants: (tab?: 'roster' | 'rename') => void
}

const SPEAKER_ROLES: SpeakerRole[] = [
  '審查委員',
  '主席／長官',
  '業務單位',
  '我方團隊',
  '團隊旁白',
]

export function LiveStudioView({
  meeting,
  audioSegments,
  referenceFiles,
  settings,
  glossary,
  onUpdateMeeting,
  recorder,
  speakerName,
  speakerRole,
  onSpeakerChange,
  onStartRecording,
  liveAI,
  liveStatus,
  onToggleLiveAI,
  onLearnTerm,
  onNotify,
  onGoToImport,
  onGoToDocs,
  onOpenParticipants,
}: LiveStudioViewProps) {
  const isReviewerMode = meeting.roleMode === 'reviewer'
  const participants = useMemo(
    () =>
      meeting.participants && meeting.participants.length > 0
        ? meeting.participants
        : DEFAULT_PARTICIPANTS,
    [meeting.participants]
  )
  const expectedCount = meeting.expectedParticipantCount ?? participants.length

  const [quickInput, setQuickInput] = useState('')
  const [questionFilter, setQuestionFilter] = useState<'all' | 'pending' | 'answered'>('all')
  const [mobilePane, setMobilePane] = useState<'transcript' | 'questions'>('questions')
  const [isExtracting, setIsExtracting] = useState(false)
  const [isPreReviewing, setIsPreReviewing] = useState(false)
  const [generatingReplyId, setGeneratingReplyId] = useState<string | null>(null)
  const audio = useMeetingAudio(audioSegments)
  const activeAudioUrl = audio.url
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)

  // Keyboard shortcuts 1-9 (when not focused inside an input/textarea/select) to switch speaker instantly
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const idx = Number(e.key) - 1
      if (Number.isInteger(idx) && idx >= 0 && idx < participants.length && idx < 9) {
        const picked = participants[idx]
        onSpeakerChange(picked.name, picked.role)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [participants, onSpeakerChange])

  const isRecordingHere = recorder.recordingMeetingId === meeting.id
  const isRecordingElsewhere = recorder.isRecording && !isRecordingHere
  const currentSec = isRecordingHere ? recorder.positionSec : meeting.durationSec || 0

  // Follows new lines only while the end is in view, so reading back is not interrupted
  const [followEnd, setFollowEnd] = useState(true)
  const lastScrollTopRef = useRef(0)
  useEffect(() => {
    if (isRecordingHere) setFollowEnd(true)
  }, [isRecordingHere])
  useEffect(() => {
    if (isRecordingHere && followEnd) transcriptEndRef.current?.scrollIntoView({ block: 'end' })
  }, [meeting.transcript.length, isRecordingHere, followEnd])

  const pendingCount = useMemo(
    () => meeting.questions.filter((q) => q.status !== 'answered').length,
    [meeting.questions]
  )
  const answeredCount = meeting.questions.length - pendingCount

  const toAskCount = useMemo(
    () => (meeting.reviewerInquiries || []).filter((i) => i.status === 'to-ask').length,
    [meeting.reviewerInquiries]
  )

  const visibleQuestions = useMemo(() => {
    if (questionFilter === 'pending') return meeting.questions.filter((q) => q.status !== 'answered')
    if (questionFilter === 'answered') return meeting.questions.filter((q) => q.status === 'answered')
    return meeting.questions
  }, [meeting.questions, questionFilter])

  const handleAddQuickEntry = (asRole?: SpeakerRole) => {
    const text = quickInput.trim()
    if (!text) return
    const targetRole = asRole || speakerRole
    const corrected = applyGlossaryCorrections(text, glossary)
    const timestampSec = isRecordingHere
      ? currentSec
      : (meeting.transcript[meeting.transcript.length - 1]?.timestampSec || 0) + 15

    const newEntry: TranscriptEntry = {
      id: generateId('tr'),
      timestampSec,
      speaker: targetRole === '團隊旁白' ? '我方團隊（旁白）' : speakerName || targetRole,
      role: targetRole,
      text: corrected,
      source: 'manual',
      isRefined: true,
    }

    onUpdateMeeting((prev) => ({
      ...prev,
      transcript: [...prev.transcript, newEntry],
      updatedAt: Date.now(),
    }))
    setQuickInput('')
  }

  const handleAddQuickInquiry = () => {
    const text = quickInput.trim()
    if (!text) return
    const corrected = applyGlossaryCorrections(text, glossary)
    const timestampSec = isRecordingHere ? currentSec : 0
    const nextOrder = (meeting.reviewerInquiries || []).length + 1
    const newInquiry: ReviewerInquiry = {
      id: generateId('ri'),
      orderNo: nextOrder,
      timestampSec,
      source: 'manual',
      category: '一般疑問',
      severity: '中',
      pageRef: timestampSec > 0 ? `現場時間 ${formatTimecode(timestampSec)}` : '',
      evidenceGap: `現場速記疑點：${corrected}`,
      questionDraft: corrected,
      formalComment: corrected,
      presenterReply: '',
      status: 'to-ask',
      createdAt: Date.now(),
    }
    onUpdateMeeting((prev) => ({
      ...prev,
      reviewerInquiries: [...(prev.reviewerInquiries || []), newInquiry],
      updatedAt: Date.now(),
    }))
    setQuickInput('')
    setMobilePane('questions')
    onNotify(`已加入委員審查提問清單 #${nextOrder}`)
  }

  const handlePromoteToQuestion = (entry: TranscriptEntry) => {
    if (isReviewerMode) {
      const nextOrder = (meeting.reviewerInquiries || []).length + 1
      const snippet = entry.text.slice(0, 48) + (entry.text.length > 48 ? '…' : '')
      const newInquiry: ReviewerInquiry = {
        id: generateId('ri'),
        orderNo: nextOrder,
        timestampSec: entry.timestampSec,
        source: 'manual',
        category: '一般疑問',
        severity: '中',
        pageRef: `簡報時間 ${formatTimecode(entry.timestampSec)}`,
        evidenceGap: `簡報／發言提及：「${entry.text}」`,
        questionDraft: `針對剛才簡報提到「${snippet}」部分，請簡報單位補充具體佐證數據與書面依據。`,
        formalComment: `請就簡報說明之「${snippet}」補充具體量化佐證資料，並確認與報告書內容一致。`,
        presenterReply: '',
        status: 'to-ask',
        createdAt: Date.now(),
      }
      onUpdateMeeting((prev) => ({
        ...prev,
        reviewerInquiries: [...(prev.reviewerInquiries || []), newInquiry],
        updatedAt: Date.now(),
      }))
      setMobilePane('questions')
      onNotify(`已加入委員審查提問清單 #${nextOrder}`)
      return
    }

    const newQ: CommitteeQuestion = {
      id: generateId('q'),
      orderNo: meeting.questions.length + 1,
      timestampSec: entry.timestampSec,
      speaker: entry.speaker || '審查委員',
      category: '一般意見',
      pageRef: '',
      regulationRef: '',
      questionText: entry.text,
      teamHint: '',
      spokenReplyDraft: '',
      formalResponse: '',
      revisedPage: '',
      owner: '',
      status: 'pending',
      createdAt: Date.now(),
      sourceQuote: entry.text,
    }
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: [...prev.questions, newQ],
      updatedAt: Date.now(),
    }))
    setMobilePane('questions')
    onNotify(`已加入提問追蹤板 #${newQ.orderNo}`)
  }

  const handleRunPreReview = async () => {
    if (!referenceFiles.length && !meeting.referenceDocs.length) {
      onNotify('請先至「紀錄與匯出」上傳 PDF 報告書／簡報，或貼上書面重點後再執行書面預審。')
      onGoToDocs()
      return
    }
    setIsPreReviewing(true)
    try {
      const { inquiries, usedLocalFallback } = await runPreMeetingPDFReview({
        meeting,
        referenceFiles,
        settings,
        glossary,
      })
      onUpdateMeeting((prev) => ({
        ...prev,
        reviewerInquiries: [...(prev.reviewerInquiries || []), ...inquiries],
        updatedAt: Date.now(),
      }))
      setMobilePane('questions')
      onNotify(
        usedLocalFallback
          ? `已依本地檢核範本新增 ${inquiries.length} 條預審提問（填入 Gemini API Key 可精讀 PDF 頁碼抓漏）`
          : `AI 書面預審完成！已從書面資料自動產出 ${inquiries.length} 條審查提問。`
      )
    } catch (err) {
      onNotify(`書面預審失敗：${err instanceof Error ? err.message : '請檢查 API 設定'}`)
    } finally {
      setIsPreReviewing(false)
    }
  }

  const handleCrossCheckLive = async () => {
    if (!meeting.transcript.length) {
      onNotify('目前尚未有現場簡報逐字稿，請先開始錄音、輸入重點或匯入音檔。')
      return
    }
    setIsExtracting(true)
    try {
      const { inquiries, usedLocalFallback } = await crossCheckLivePresentationForReviewer({
        meeting,
        referenceFiles,
        settings,
        glossary,
      })
      if (inquiries.length > 0) {
        onUpdateMeeting((prev) => ({
          ...prev,
          reviewerInquiries: [...(prev.reviewerInquiries || []), ...inquiries],
          updatedAt: Date.now(),
        }))
        setMobilePane('questions')
        onNotify(
          usedLocalFallback
            ? `已用本地規則標記 ${inquiries.length} 條簡報疑點（設定 Gemini API Key 可自動比對 PDF 報告書抓矛盾）`
            : `AI 已交叉比對現場簡報與書面資料，產出 ${inquiries.length} 條精準提問！`
        )
      } else {
        onNotify('比對完成，目前未偵測到新的未追蹤疑點，也可點逐字稿旁的「標記疑點提問」手動加入。')
      }
    } catch (err) {
      onNotify(`交叉比對失敗：${err instanceof Error ? err.message : '請檢查 API 設定'}`)
    } finally {
      setIsExtracting(false)
    }
  }

  const handleExtractQuestions = async () => {
    if (!meeting.transcript.length) {
      onNotify('目前尚未有逐字稿，請先開始錄音、手動輸入或匯入音檔。')
      return
    }
    setIsExtracting(true)
    try {
      const { refinedEntries, newQuestions, usedLocalFallback } =
        await extractQuestionsFromLiveTranscript({ meeting, settings, glossary })

      onUpdateMeeting((prev) => {
        let updatedTranscript = prev.transcript
        if (refinedEntries?.length) {
          const map = new Map(refinedEntries.map((r) => [r.id, r]))
          updatedTranscript = prev.transcript.map((item) => {
            const hit = map.get(item.id)
            return hit
              ? { ...item, text: hit.text, role: hit.role, speaker: hit.speaker, isRefined: true }
              : item
          })
        }
        return {
          ...prev,
          transcript: updatedTranscript,
          questions: [...prev.questions, ...newQuestions],
          updatedAt: Date.now(),
        }
      })

      if (newQuestions.length > 0) {
        onNotify(
          usedLocalFallback
            ? `已用本地智慧規則抽取 ${newQuestions.length} 項委員提問（填入 Gemini API Key 可享更精準 AI 精修）`
            : `AI 已精修逐字稿並新增 ${newQuestions.length} 項委員提問與回覆草稿！`
        )
        setMobilePane('questions')
      } else {
        onNotify(
          usedLocalFallback
            ? '未偵測到新的條列提問，你也可以點選逐字稿旁的「轉為提問」手動加入。'
            : '已完成逐字稿精修，目前沒有新增未追蹤的委員提問。'
        )
      }
    } catch (err) {
      onNotify(`分析失敗：${err instanceof Error ? err.message : '請檢查 API 設定'}`)
    } finally {
      setIsExtracting(false)
    }
  }

  const handleGenerateReply = async (question: CommitteeQuestion) => {
    setGeneratingReplyId(question.id)
    try {
      const res = await generateSpokenReplyForQuestion({
        question,
        meeting,
        settings,
        glossary,
      })
      onUpdateMeeting((prev) => ({
        ...prev,
        questions: prev.questions.map((q) =>
          q.id === question.id
            ? {
                ...q,
                spokenReplyDraft: res.spokenReplyDraft,
                formalResponse: q.formalResponse || res.formalResponse,
              }
            : q
        ),
        updatedAt: Date.now(),
      }))
      onNotify(
        res.usedLocalFallback
          ? '已生成現場口頭回覆模板（設定 Gemini API Key 可依簡報資料生成客製化回覆）'
          : `已為 #${question.orderNo} 生成現場口頭回覆小抄！`
      )
    } catch (err) {
      onNotify(`生成回覆失敗：${err instanceof Error ? err.message : '未知錯誤'}`)
    } finally {
      setGeneratingReplyId(null)
    }
  }

  const handleAddBlankQuestion = () => {
    const newQ: CommitteeQuestion = {
      id: generateId('q'),
      orderNo: meeting.questions.length + 1,
      timestampSec: currentSec,
      speaker: speakerName || '審查委員',
      category: '一般意見',
      pageRef: '',
      regulationRef: '',
      questionText: '',
      teamHint: '',
      spokenReplyDraft: '',
      formalResponse: '',
      revisedPage: '',
      owner: '',
      status: 'pending',
      createdAt: Date.now(),
    }
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: [...prev.questions, newQ],
      updatedAt: Date.now(),
    }))
  }

  const updateQuestion = (id: string, patch: Partial<CommitteeQuestion>) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: prev.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)),
      updatedAt: Date.now(),
    }))
  }

  const deleteQuestion = (id: string) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      questions: prev.questions
        .filter((q) => q.id !== id)
        .map((q, idx) => ({ ...q, orderNo: idx + 1 })),
      updatedAt: Date.now(),
    }))
  }

  const copyText = async (text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      onNotify('已複製回覆要點到剪貼簿')
    } catch {
      onNotify('複製失敗，請手動選取文字')
    }
  }

  const jumpAudioTo = (sec: number) => {
    if (activeAudioUrl && !audio.jumpTo(sec)) onNotify('這個時間點沒有對應的錄音檔')
  }

  const latest = {
    promote: handlePromoteToQuestion,
    jump: jumpAudioTo,
    getMeeting: () => meeting,
    update: onUpdateMeeting,
    learn: onLearnTerm,
    notify: onNotify,
    updateQuestion,
    deleteQuestion,
    copy: (text: string) => void copyText(text),
    generateReply: (q: CommitteeQuestion) => void handleGenerateReply(q),
  }
  const latestRef = useRef(latest)
  useLayoutEffect(() => {
    latestRef.current = latest
  })
  // One object for the life of the view, so unchanged rows and cards can skip rendering
  const [actions] = useState<TranscriptActions & QuestionActions>(() => ({
    promote: (entry) => latestRef.current.promote(entry),
    jump: (sec) => latestRef.current.jump(sec),
    getMeeting: () => latestRef.current.getMeeting(),
    update: (updater) => latestRef.current.update(updater),
    learn: (...args) => latestRef.current.learn(...args),
    notify: (msg) => latestRef.current.notify(msg),
    updateQuestion: (id, patch) => latestRef.current.updateQuestion(id, patch),
    deleteQuestion: (id) => latestRef.current.deleteQuestion(id),
    copy: (text) => latestRef.current.copy(text),
    generateReply: (q) => latestRef.current.generateReply(q),
  }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Live Recorder Bar */}
      <div className="recorder-strip">
        <div className="recorder-controls">
          {!isRecordingHere ? (
            <button
              id="btn-start-recording"
              className="btn btn-danger"
              onClick={onStartRecording}
              disabled={isRecordingElsewhere}
              title={isRecordingElsewhere ? '另一場會議正在錄音' : undefined}
            >
              <Mic size={16} />
              開始即時錄音
            </button>
          ) : (
            <>
              <button
                id="btn-pause-recording"
                className="btn btn-secondary"
                onClick={recorder.togglePause}
              >
                {recorder.isPaused ? <Play size={15} /> : <Pause size={15} />}
                {recorder.isPaused ? '繼續' : '暫停'}
              </button>
              <button
                id="btn-stop-recording"
                className="btn btn-danger"
                onClick={recorder.stopRecording}
              >
                <Square size={14} />
                結束並存檔
              </button>
            </>
          )}

          <div className="record-timer" aria-label="錄音時間">
            {isRecordingHere && !recorder.isPaused && <span className="rec-dot" />}
            {formatTimecode(isRecordingHere ? recorder.elapsedSec : meeting.durationSec)}
          </div>

          {isRecordingHere && <LevelMeter analyser={recorder.analyser} paused={recorder.isPaused} />}

          <button
            id="btn-live-ai"
            type="button"
            className={`btn btn-sm ${liveAI ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={liveAI}
            onClick={onToggleLiveAI}
            title="錄音時每 30～45 秒將聲音傳送給 Gemini，自動更新逐字稿並抓取提問"
          >
            {isRecordingHere && liveStatus.busy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            AI 即時轉譯：{liveAI ? '開' : '關'}
          </button>

          <div className="speaker-selector">
            <select
              aria-label="發言角色"
              className="select-inline"
              value={speakerRole}
              onChange={(e) => {
                const role = e.target.value as SpeakerRole
                const name =
                  role === '審查委員' ? '審查委員 A' : role === '團隊旁白' ? '我方團隊（旁白）' : role
                onSpeakerChange(name, role)
              }}
            >
              {SPEAKER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <input
              aria-label="發言人名稱"
              className="input-inline"
              style={{ width: 124 }}
              value={speakerName}
              onChange={(e) => onSpeakerChange(e.target.value, speakerRole)}
              placeholder="發言人稱謂"
            />
          </div>
        </div>

        <div className="recorder-controls">
          {isReviewerMode ? (
            <>
              <button
                id="btn-reviewer-crosscheck"
                className="btn btn-primary"
                onClick={handleCrossCheckLive}
                disabled={isExtracting}
              >
                {isExtracting ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
                {hasConfiguredAIKey(settings) ? 'AI 比對報告＆產出提問' : '本地標記簡報疑點'}
              </button>
              <button
                id="btn-goto-docs"
                className="btn btn-secondary btn-sm"
                onClick={onGoToDocs}
                title="前往上傳 PDF 報告書／簡報並執行會前書面預審"
              >
                <FileSearch size={15} />
                書面 PDF ({referenceFiles.length})
              </button>
            </>
          ) : (
            <button
              id="btn-extract-questions"
              className="btn btn-primary"
              onClick={handleExtractQuestions}
              disabled={isExtracting}
            >
              {isExtracting ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}
              {hasConfiguredAIKey(settings) ? 'AI 精修＆抓取提問' : '智慧抓取提問'}
            </button>
          )}
          <button className="btn btn-secondary btn-sm" onClick={onGoToImport}>
            <FileAudio size={15} />
            音檔 ({audioSegments.length})
          </button>
        </div>
      </div>

      {/* Live Speaker Quick-Switch Bar (Roster + 1-9 Shortcuts + Batch Rename) */}
      <div className="speaker-quick-bar" aria-label="與會發言人快選列">
        <span className="speaker-quick-label">
          <Users size={13} />
          與會 ({expectedCount}人)
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, overflowX: 'auto' }}>
          {participants.map((p, idx) => {
            const isCurrent = speakerName === p.name && speakerRole === p.role
            return (
              <button
                key={p.id}
                type="button"
                className={`speaker-chip ${isCurrent ? 'active' : ''} ${p.role === '團隊旁白' ? 'whisper-chip' : ''}`}
                onClick={() => {
                  onSpeakerChange(p.name, p.role)
                }}
                title={
                  p.voiceHint
                    ? `${p.name}（${p.role}｜${p.voiceHint}）`
                    : `${p.name}（${p.role}）`
                }
              >
                {idx < 9 && <span className="shortcut-key">{idx + 1}</span>}
                <span>{p.name}</span>
              </button>
            )
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            id="btn-open-roster"
            type="button"
            className="btn btn-secondary btn-xs"
            onClick={() => onOpenParticipants('roster')}
          >
            <Users size={12} />
            與會名單
          </button>
          <button
            id="btn-open-batch-rename"
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => onOpenParticipants('rename')}
            title="將整場會議的語者名稱一次批次更名"
          >
            <RefreshCw size={12} />
            批次更名
          </button>
        </div>
      </div>

      {/* Status / Error Feedback */}
      {(recorder.errorMessage || (isRecordingHere && recorder.statusMessage)) && (
        <div style={{ padding: '8px 18px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-subtle)' }}>
          {recorder.errorMessage ? (
            <div className="notice-banner error">{recorder.errorMessage}</div>
          ) : (
            <div className="notice-banner info">{recorder.statusMessage}</div>
          )}
        </div>
      )}

      {liveAI && liveStatus.error && (
        <div className="notice-banner warning" role="status">{liveStatus.error}</div>
      )}

      {/* Optional compact audio player when meeting has recorded/imported audio */}
      <MeetingAudioBar audio={audio} meeting={meeting} />

      {/* Mobile Pane Switcher */}
      <div className="live-mobile-toggle">
        <button
          className={`btn btn-sm ${mobilePane === 'questions' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ flex: 1 }}
          onClick={() => setMobilePane('questions')}
        >
          {isReviewerMode
            ? `審查提問清單（待提 ${toAskCount}）`
            : `提問回覆板（待回 ${pendingCount}）`}
        </button>
        <button
          className={`btn btn-sm ${mobilePane === 'transcript' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ flex: 1 }}
          onClick={() => setMobilePane('transcript')}
        >
          {isReviewerMode
            ? `簡報逐字稿（${meeting.transcript.length}）`
            : `即時逐字稿（${meeting.transcript.length}）`}
        </button>
      </div>

      {/* Dual Split Studio */}
      <div className="studio-split">
        {/* LEFT PANE: Live Transcript Stream */}
        <section className={`studio-pane left-pane ${mobilePane !== 'transcript' ? 'hidden-mobile' : ''}`}>
          <div className="pane-header">
            <div className="pane-title">
              {isReviewerMode ? '現場簡報逐字稿' : '即時逐字稿'}
              <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-muted)' }}>
                （共 {meeting.transcript.length} 段）
              </span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              {liveAI
                ? liveStatus.doneSec !== null
                  ? `AI 已轉譯到 ${formatTimecode(liveStatus.doneSec)}${liveStatus.queuedSec > 60 ? `，還有約 ${Math.ceil(liveStatus.queuedSec / 60)} 分鐘補轉中` : ''}`
                  : 'AI 即時轉譯已開啟，約 1 分鐘後出現第一段'
                : recorder.speechSupported
                  ? '瀏覽器字幕（僅供參考）'
                  : '純錄音模式'}
            </span>
          </div>

          {isRecordingHere && !followEnd && (
            <button type="button" className="btn btn-primary btn-xs follow-latest" onClick={() => setFollowEnd(true)}>
              回到最新一段
            </button>
          )}
          <div
            className="pane-scroll"
            onScroll={(e) => {
              const el = e.currentTarget
              const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 160
              // Only scrolling up means reading back; a taller new line also moves the end away
              if (nearEnd) setFollowEnd(true)
              else if (el.scrollTop < lastScrollTopRef.current - 4) setFollowEnd(false)
              lastScrollTopRef.current = el.scrollTop
            }}
          >
            {isRecordingHere && recorder.interimText && (
              <div className="interim-box">
                <Loader2 size={15} className="spin" style={{ marginTop: 3, flexShrink: 0 }} />
                <div>
                  <strong>即時辨識中：</strong>
                  {recorder.interimText}
                </div>
              </div>
            )}

            {meeting.transcript.length === 0 ? (
              <div className="empty-state">
                <Mic size={28} />
                <h3>尚未開始記錄逐字稿</h3>
                <p>
                  {isReviewerMode
                    ? '點擊上方「開始即時錄音」即時聆聽廠商簡報，結束或中途點擊「AI 比對報告＆產出提問」即可自動交叉核對書面 PDF 抓疑點。'
                    : '點擊上方「開始即時錄音」即可同步開啟即時字幕，並將整場會議錄成一個檔案，或直接在下方輸入現場重點／前往「匯入音檔」整理既有錄音。'}
                </p>
              </div>
            ) : (
              meeting.transcript.map((entry) => (
                <TranscriptRow
                  key={entry.id}
                  entry={entry}
                  isReviewerMode={isReviewerMode}
                  playable={Boolean(activeAudioUrl)}
                  actions={actions}
                />
              ))
            )}
            <div ref={transcriptEndRef} />
          </div>

          {/* Quick Live Note Composer */}
          <div className="quick-composer">
            <input
              id="input-quick-transcript"
              value={quickInput}
              onChange={(e) => setQuickInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleAddQuickEntry()
                }
              }}
              placeholder={
                isReviewerMode
                  ? '速記簡報內容或疑點（按 Enter 記為逐字稿，或點「記疑點」直入提問清單）...'
                  : '現場速記委員意見或同事旁白（按 Enter 送出）...'
              }
            />
            {isReviewerMode ? (
              <button
                id="btn-quick-inquiry"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleAddQuickInquiry}
                title="直接將輸入文字建立為右側「委員審查提問」卡片"
              >
                記疑點
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleAddQuickEntry('團隊旁白')}
                title="記錄團隊內部旁白線索（會自動納入回覆參考）"
              >
                旁白
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => handleAddQuickEntry()}
            >
              送出
            </button>
          </div>
        </section>

        {/* RIGHT PANE: Reviewer Inquiry Board (Reviewer Mode) OR Committee Question Tracker (Team Mode) */}
        <section className={`studio-pane right-pane ${mobilePane !== 'questions' ? 'hidden-mobile' : ''}`}>
          {isReviewerMode ? (
            <ReviewerInquiryBoard
              meeting={meeting}
              referenceFiles={referenceFiles}
              settings={settings}
              glossary={glossary}
              activeAudioUrl={activeAudioUrl}
              onJumpAudio={jumpAudioTo}
              onUpdateMeeting={onUpdateMeeting}
              onRunPreReview={handleRunPreReview}
              isRunningPreReview={isPreReviewing}
              onGoToDocs={onGoToDocs}
              onNotify={onNotify}
            />
          ) : (
            <>
              <div className="pane-header">
                <div className="pane-title">
                  委員／長官提問追蹤板
                  <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-muted)' }}>
                    待回覆 {pendingCount} / 已回覆 {answeredCount}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div className="filter-pills">
                    <button
                      className={`filter-pill ${questionFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setQuestionFilter('all')}
                    >
                      全部 ({meeting.questions.length})
                    </button>
                    <button
                      className={`filter-pill ${questionFilter === 'pending' ? 'active' : ''}`}
                      onClick={() => setQuestionFilter('pending')}
                    >
                      待回覆 ({pendingCount})
                    </button>
                    <button
                      className={`filter-pill ${questionFilter === 'answered' ? 'active' : ''}`}
                      onClick={() => setQuestionFilter('answered')}
                    >
                      已回覆 ({answeredCount})
                    </button>
                  </div>
                  <button
                    id="btn-add-question"
                    className="btn btn-secondary btn-xs"
                    onClick={handleAddBlankQuestion}
                  >
                    <Plus size={13} />
                    新增條目
                  </button>
                </div>
              </div>

              <div className="pane-scroll">
                {visibleQuestions.length === 0 ? (
                  <div className="empty-state">
                    <CheckCircle2 size={28} />
                    <h3>{questionFilter === 'pending' ? '所有提問皆已回覆！' : '尚無委員提問項目'}</h3>
                    <p>
                      點擊上方「AI 精修＆抓取提問」，系統會自動把逐字稿中的第 1、2、3... 點審查意見拆解成可追蹤卡片並生成口頭回覆要點。
                    </p>
                  </div>
                ) : (
                  visibleQuestions.map((q) => (
                    <QuestionCard
                      key={q.id}
                      question={q}
                      transcript={meeting.transcript}
                      playable={Boolean(activeAudioUrl)}
                      isGenerating={generatingReplyId === q.id}
                      actions={actions}
                    />
                  ))
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
