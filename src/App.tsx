import {
  BookOpen,
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileAudio,
  FileText,
  Menu,
  Mic,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ImportJob, ImportNote } from './components/AudioImportView'
import { FullPageNotice } from './components/FullPageNotice'
import { LiveStudioView } from './components/LiveStudioView'
import { RecordingBar } from './components/RecordingBar'
import type { PdfJob } from './components/ReferenceFilesPanel'
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_PARTICIPANTS,
  clearAllSensitiveLocalData,
  createDemoMeetings,
  db,
  initializeDatabaseIfEmpty,
  loadAISettings,
  saveAISettings,
} from './db/database'
import { MeetingPersistenceQueue } from './db/persistence'
import { useLiveRecorder } from './hooks/useLiveRecorder'
import { useMeetingAudio } from './hooks/useMeetingAudio'
import { usePWAInstall } from './hooks/usePWAInstall'
import { usePWAUpdate } from './hooks/usePWAUpdate'
import { useSingleWindow } from './hooks/useSingleWindow'
import {
  type SpeakerMark,
  clearCachedGeminiFiles,
  hasConfiguredAIKey,
  hydrateUnfinishedSegmentIds,
  transcribeLiveWindow,
} from './services/aiService'
import { restoreBackup } from './services/backupService'
import { type LiveJob, type LiveStatus, LiveTranscriber } from './services/liveTranscriber'
import { recoverInterruptedRecordings } from './services/recordingStore'
import type {
  AISettings,
  ActiveTab,
  AppRoleMode,
  AudioSegmentRecord,
  GlossaryTerm,
  Meeting,
  ReferenceFileRecord,
  SpeakerRole,
} from './types/meeting'
import { formatLocalDate, generateId } from './utils/format'
import { applyLiveTranscript } from './utils/liveMerge'
import { encodeWav } from './utils/pcm'

const AudioImportView = lazy(() =>
  import('./components/AudioImportView').then((m) => ({ default: m.AudioImportView }))
)
const MinutesExportView = lazy(() =>
  import('./components/MinutesExportView').then((m) => ({ default: m.MinutesExportView }))
)
const SettingsGlossaryView = lazy(() =>
  import('./components/SettingsGlossaryView').then((m) => ({ default: m.SettingsGlossaryView }))
)
const ParticipantsModal = lazy(() =>
  import('./components/ParticipantsModal').then((m) => ({ default: m.ParticipantsModal }))
)
const UserManualModal = lazy(() =>
  import('./components/UserManualModal').then((m) => ({ default: m.UserManualModal }))
)
const InstallModal = lazy(() =>
  import('./components/InstallModal').then((m) => ({ default: m.InstallModal }))
)

interface ActiveSpeaker {
  name: string
  role: SpeakerRole
}

/** Terms entered for one meeting come first, where models with a keyword limit still see them. */
function withMeetingTerms(glossary: GlossaryTerm[], terms: string[] | undefined): GlossaryTerm[] {
  if (!terms?.length) return glossary
  const known = new Set(glossary.map((g) => g.term))
  const extra = terms
    .filter((t) => !known.has(t))
    .map((term) => ({ id: `meeting-${term}`, term, aliases: [], category: '本場常用詞' }))
  return [...extra, ...glossary]
}

function createBlankMeeting(title = '新審查／工作會議', roleMode: AppRoleMode = 'team'): Meeting {
  const now = Date.now()
  return {
    id: generateId('mtg'),
    title,
    projectCode: '',
    meetingType: '審查會議',
    location: '',
    dateStr: formatLocalDate(),
    createdAt: now,
    updatedAt: now,
    durationSec: 0,
    roleMode,
    expectedParticipantCount: DEFAULT_PARTICIPANTS.length,
    participants: DEFAULT_PARTICIPANTS.map((p) => ({ ...p, id: generateId('p') })),
    transcript: [],
    questions: [],
    reviewerInquiries: [],
    summary: {
      executiveSummary: '',
      keyDecisions: [],
      policyHighlights: [],
      actionItems: [],
      updatedAt: now,
    },
    referenceDocs: [],
  }
}

const LazyFallback = (
  <div style={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-muted)' }}>
    正在載入介面...
  </div>
)

export default function App() {
  const [ready, setReady] = useState(false)
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [activeMeetingId, setActiveMeetingId] = useState<string>('')
  const [audioSegments, setAudioSegments] = useState<AudioSegmentRecord[]>([])
  const [referenceFiles, setReferenceFiles] = useState<ReferenceFileRecord[]>([])
  const [glossary, setGlossary] = useState<GlossaryTerm[]>([])
  const [settings, setSettings] = useState<AISettings>(() => loadAISettings())
  const [activeTab, setActiveTab] = useState<ActiveTab>('live')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [installModalOpen, setInstallModalOpen] = useState(false)
  const [manualModalOpen, setManualModalOpen] = useState(false)
  const [participantsModalTab, setParticipantsModalTab] = useState<'roster' | 'rename' | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)

  const [bootError, setBootError] = useState('')
  const [saveFailed, setSaveFailed] = useState(false)

  // Kept at app level because transcription and PDF analysis continue after switching tabs
  const [importJob, setImportJob] = useState<ImportJob | null>(null)
  const [importNotes, setImportNotes] = useState<Record<string, ImportNote>>({})
  const importAbortRef = useRef<AbortController | null>(null)

  const [pdfJob, setPdfJob] = useState<PdfJob | null>(null)
  const pdfAbortRef = useRef<AbortController | null>(null)

  const handleImportNote = useCallback(
    (meetingId: string, note: ImportNote) => setImportNotes((prev) => ({ ...prev, [meetingId]: note })),
    []
  )
  const appWindow = useSingleWindow()
  const isActiveWindow = appWindow.state === 'active'
  const [speakers, setSpeakers] = useState<Record<string, ActiveSpeaker>>({})

  const pwa = usePWAInstall()
  const pwaUpdate = usePWAUpdate()

  // Apply light/dark/system theme to documentElement
  useEffect(() => {
    const mode = settings.theme || 'light'
    const apply = () => {
      const dark =
        mode === 'dark' ||
        (mode === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    if (mode !== 'system' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
  }, [])

  useEffect(() => {
    if (!toastMsg) return
    const timer = window.setTimeout(() => setToastMsg(null), 3800)
    return () => window.clearTimeout(timer)
  }, [toastMsg])

  // Debounced, serialized IndexedDB persistence queue (never calls put inside React state updaters)
  const persistenceRef = useRef<MeetingPersistenceQueue | null>(null)
  useEffect(() => {
    const queue = new MeetingPersistenceQueue((m) => db.meetings.put(m), setSaveFailed, 350)
    persistenceRef.current = queue
    const flushOnHide = () => {
      if (document.visibilityState === 'hidden') void queue.flushAll()
    }
    const flushNow = () => {
      void queue.flushAll()
    }
    document.addEventListener('visibilitychange', flushOnHide)
    window.addEventListener('pagehide', flushNow)
    window.addEventListener('beforeunload', flushNow)
    return () => {
      document.removeEventListener('visibilitychange', flushOnHide)
      window.removeEventListener('pagehide', flushNow)
      window.removeEventListener('beforeunload', flushNow)
      void queue.flushAll()
      queue.dispose()
      persistenceRef.current = null
    }
  }, [])

  // Initial IndexedDB hydration
  useEffect(() => {
    if (!isActiveWindow) return
    let mounted = true
    const boot = async () => {
      await initializeDatabaseIfEmpty()
      const [recovered] = await Promise.all([
        recoverInterruptedRecordings().catch(() => 0),
        hydrateUnfinishedSegmentIds().catch(() => undefined),
      ])
      const allMeetings = await db.meetings.orderBy('updatedAt').reverse().toArray()
      const allGlossary = await db.glossary.toArray()
      if (!mounted) return
      setMeetings(allMeetings)
      setGlossary(allGlossary)
      if (allMeetings.length > 0) {
        setActiveMeetingId(allMeetings[0].id)
      }
      setReady(true)
      if (recovered > 0) showToast(`已復原 ${recovered} 筆上次未正常結束的錄音，請到「匯入音檔」查看`)
    }
    boot().catch((err) => {
      if (mounted) setBootError(err instanceof Error ? err.message : String(err))
    })
    return () => {
      mounted = false
    }
  }, [showToast, isActiveWindow])

  // Load audio segments and PDF reference files for active meeting
  useEffect(() => {
    if (!activeMeetingId) return
    let mounted = true
    db.audioSegments
      .where('meetingId')
      .equals(activeMeetingId)
      .sortBy('createdAt')
      .then((list) => {
        if (mounted) setAudioSegments(list)
      })
    db.referenceFiles
      .where('meetingId')
      .equals(activeMeetingId)
      .sortBy('createdAt')
      .then((list) => {
        if (mounted) setReferenceFiles(list)
      })
    return () => {
      mounted = false
    }
  }, [activeMeetingId])

  const activeMeeting = useMemo(
    () => meetings.find((m) => m.id === activeMeetingId) || meetings[0] || null,
    [meetings, activeMeetingId]
  )

  const isReviewerMode = activeMeeting?.roleMode === 'reviewer'

  const pendingQuestionsCount = useMemo(() => {
    if (!activeMeeting) return 0
    if (activeMeeting.roleMode === 'reviewer') {
      return (activeMeeting.reviewerInquiries || []).filter((i) => i.status === 'to-ask').length
    }
    return activeMeeting.questions.filter((q) => q.status !== 'answered').length
  }, [activeMeeting])

  // Keep a ref to latest meetings so persistence scheduling stays outside state updaters
  const meetingsRef = useRef(meetings)
  useLayoutEffect(() => {
    meetingsRef.current = meetings
  })

  const updateMeetingById = useCallback((id: string, updater: (prev: Meeting) => Meeting) => {
    if (!id) return
    setMeetings((prevList) => {
      let changed: Meeting | null = null
      const nextList = prevList.map((m) => {
        if (m.id !== id) return m
        const updated = updater(m)
        if (updated !== m) changed = updated
        return updated
      })
      if (changed) {
        const snapshot = changed
        queueMicrotask(() => persistenceRef.current?.schedule(snapshot))
      }
      return nextList
    })
  }, [])

  const activeId = activeMeeting?.id ?? ''

  const handleUpdateActiveMeeting = useCallback(
    (updater: (prev: Meeting) => Meeting) => updateMeetingById(activeId, updater),
    [activeId, updateMeetingById]
  )

  const activeIdRef = useRef(activeId)
  useEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  // Shared audio player persists across LiveStudioView & MinutesExportView tabs
  const meetingAudio = useMeetingAudio(audioSegments)

  // Recordings and imports can finish after the user has moved on to another meeting
  const handleSegmentAdded = useCallback((seg: AudioSegmentRecord) => {
    if (seg.meetingId !== activeIdRef.current) return
    setAudioSegments((prev) =>
      [...prev.filter((item) => item.id !== seg.id), seg].sort((a, b) => a.createdAt - b.createdAt)
    )
  }, [])

  const getSpeaker = (meeting: Meeting | null | undefined): ActiveSpeaker => {
    if (meeting && speakers[meeting.id]) return speakers[meeting.id]
    return meeting?.roleMode === 'reviewer'
      ? { name: '簡報單位', role: '業務單位' }
      : { name: '審查委員 A', role: settings.speakerDefaultRole || '審查委員' }
  }

  const handleSpeakerChange = useCallback(
    (name: string, role: SpeakerRole) =>
      setSpeakers((prev) => ({ ...prev, [activeId]: { name, role } })),
    [activeId]
  )

  const activeGlossary = useMemo(() => withMeetingTerms(glossary, activeMeeting?.terms), [glossary, activeMeeting?.terms])

  const [recordingId, setRecordingId] = useState<string | null>(null)
  const recordingMeeting = meetings.find((m) => m.id === recordingId)
  const recordingSpeaker = getSpeaker(recordingMeeting)
  const recordingGlossary = useMemo(
    () => withMeetingTerms(glossary, recordingMeeting?.terms),
    [glossary, recordingMeeting?.terms]
  )

  // Live AI now works for both Gemini and OpenAI-compatible / self-hosted servers
  const liveAIReady = settings.liveAI && hasConfiguredAIKey(settings)
  const [liveStatus, setLiveStatus] = useState<LiveStatus>({ busy: false, doneSec: null, queuedSec: 0, error: '' })
  const speakerMarksRef = useRef<SpeakerMark[]>([])

  const processLiveJob = async (job: LiveJob) => {
    const meeting = meetingsRef.current.find((m) => m.id === job.meetingId)
    if (!meeting) return
    const marks = speakerMarksRef.current
    const current = marks.filter((m) => m.sec <= job.startSec).slice(-1)
    const during = marks.filter((m) => m.sec > job.startSec && m.sec < job.endSec)
    const { entries, questions } = await transcribeLiveWindow({
      audio: encodeWav([job.samples]),
      startSec: job.startSec,
      endSec: job.endSec,
      meeting,
      settings,
      glossary: recordingGlossary,
      speakerMarks: [...current, ...during],
    })
    updateMeetingById(job.meetingId, (prev) => applyLiveTranscript(prev, job, entries, questions))
    if (questions.length > 0) showToast(`AI 即時抓到 ${questions.length} 項新提問，回覆小抄已備妥`)
  }
  const processLiveJobRef = useRef(processLiveJob)
  useLayoutEffect(() => {
    processLiveJobRef.current = processLiveJob
  })
  const liveTranscriberRef = useRef<LiveTranscriber | null>(null)
  useEffect(() => {
    const instance = new LiveTranscriber((job) => processLiveJobRef.current(job), setLiveStatus)
    liveTranscriberRef.current = instance
    return () => {
      instance.clear()
      liveTranscriberRef.current = null
    }
  }, [])

  const handleToggleLiveAI = () => {
    if (!hasConfiguredAIKey(settings)) {
      showToast('AI 即時轉譯需要先設定 Gemini 或 OpenAI 相容金鑰，請先到「設定與詞庫」填入')
      return
    }
    const next = { ...settings, liveAI: !settings.liveAI }
    saveAISettings(next)
    setSettings(next)
    if (!next.liveAI) liveTranscriberRef.current?.clear()
    showToast(
      next.liveAI
        ? `已開啟 AI 即時轉譯（${settings.provider === 'gemini' ? 'Gemini' : 'OpenAI／自架相容'}）`
        : '已關閉 AI 即時轉譯'
    )
  }

  // Lives at app level: switching tabs or meetings must never interrupt a recording
  const recorder = useLiveRecorder({
    glossary: recordingGlossary,
    speaker: recordingSpeaker.name,
    role: recordingSpeaker.role,
    liveAIEnabled: liveAIReady,
    micDeviceId: settings.micDeviceId,
    farFieldMode: settings.farFieldMode,
    onTranscriptCommit: (meetingId, entry) =>
      updateMeetingById(meetingId, (prev) => ({
        ...prev,
        transcript: [...prev.transcript, entry],
        updatedAt: Date.now(),
      })),
    onSegmentSaved: handleSegmentAdded,
    onDurationChange: (meetingId, totalSec) =>
      updateMeetingById(meetingId, (prev) => ({
        ...prev,
        durationSec: Math.max(prev.durationSec, totalSec),
      })),
    onAudioWindow: (meetingId, window) => {
      if (liveAIReady) liveTranscriberRef.current?.enqueue({ ...window, meetingId })
    },
    onStopped: () => liveTranscriberRef.current?.finish(),
  })

  const positionRef = useRef(0)
  useEffect(() => {
    positionRef.current = recorder.positionSec
  }, [recorder.positionSec])
  useEffect(() => {
    if (!recorder.isRecording) return
    speakerMarksRef.current.push({
      sec: positionRef.current,
      name: recordingSpeaker.name,
      role: recordingSpeaker.role,
    })
  }, [recorder.isRecording, recordingSpeaker.name, recordingSpeaker.role])

  const handleStartRecording = () => {
    if (!activeMeeting) return
    setRecordingId(activeMeeting.id)
    speakerMarksRef.current = []
    liveTranscriberRef.current?.reset()
    void recorder.startRecording({
      meetingId: activeMeeting.id,
      startOffsetSec: activeMeeting.durationSec || 0,
      recordingNo: audioSegments.filter((seg) => seg.source === 'live-recording').length + 1,
    })
  }

  const handleLearnTerm = (wrong: string, right: string, automatic: boolean) => {
    const known = glossary.find((g) => g.term === right)
    const field = automatic ? 'aliases' : 'contextAliases'
    const base: GlossaryTerm = known ?? {
      id: generateId('g'),
      term: right,
      aliases: [],
      category: '使用者修正',
    }
    const next: GlossaryTerm = { ...base, [field]: [...new Set([...(base[field] || []), wrong])] }
    void db.glossary.put(next)
    setGlossary((prev) => [next, ...prev.filter((g) => g.id !== next.id)])
    showToast(automatic ? `已記住：以後「${wrong}」會自動改為「${right}」` : `已記住：AI 遇到「${wrong}」會依上下文判斷`)
  }

  const handleCreateNextReview = async () => {
    if (!activeMeeting) return
    const fresh: Meeting = {
      ...createBlankMeeting(`${activeMeeting.projectCode} 後續審查`, activeMeeting.roleMode || 'team'),
      projectCode: activeMeeting.projectCode,
      meetingType: activeMeeting.meetingType,
      location: activeMeeting.location,
      participants: activeMeeting.participants?.map((p) => ({ ...p, id: generateId('p') })),
      expectedParticipantCount: activeMeeting.expectedParticipantCount,
      terms: activeMeeting.terms,
    }
    await db.meetings.put(fresh)
    setMeetings((prev) => [fresh, ...prev])
    setActiveMeetingId(fresh.id)
    showToast('已建立同案件的下一次審查，並沿用名單與常用詞')
  }

  const handleSwitchRoleMode = (nextMode: AppRoleMode) => {
    if (!activeMeeting || (activeMeeting.roleMode || 'team') === nextMode) return
    setSpeakers(({ [activeMeeting.id]: _previous, ...rest }) => rest)
    handleUpdateActiveMeeting((prev) => ({
      ...prev,
      roleMode: nextMode,
      updatedAt: Date.now(),
    }))
    showToast(
      nextMode === 'reviewer'
        ? '已切換為「審查委員模式」：可上傳 PDF 預審、比對現場簡報提問並匯出委員審查意見單'
        : '已切換為「專案團隊模式」：追蹤委員意見、生成口頭回覆小抄並匯出辦理情形對照表'
    )
  }

  const handleCreateMeeting = async () => {
    const fresh = createBlankMeeting(
      `會議紀錄 ${new Date().toLocaleDateString('zh-TW')}`,
      activeMeeting?.roleMode || 'team'
    )
    await db.meetings.put(fresh)
    setMeetings((prev) => [fresh, ...prev])
    setActiveMeetingId(fresh.id)
    setActiveTab('live')
    setSidebarOpen(false)
    showToast('已建立新會議，可立即錄音、上傳 PDF 或匯入音檔！')
  }

  const handleCreateMeetingWithAudio = async (title: string, segment: AudioSegmentRecord) => {
    const fresh = createBlankMeeting(title, activeMeeting?.roleMode || 'team')
    fresh.durationSec = segment.durationSec
    const boundSeg: AudioSegmentRecord = { ...segment, meetingId: fresh.id }
    await db.meetings.put(fresh)
    await db.audioSegments.put(boundSeg)
    setMeetings((prev) => [fresh, ...prev])
    setActiveMeetingId(fresh.id)
    setAudioSegments([boundSeg])
  }

  const handleDeleteMeeting = async (id: string) => {
    setPendingDeleteId(null)
    if (recorder.recordingMeetingId === id) {
      showToast('此會議正在錄音，請先結束錄音再移除')
      return
    }
    persistenceRef.current?.cancel(id)
    const segs = await db.audioSegments.where('meetingId').equals(id).toArray()
    await db.meetings.delete(id)
    await db.audioSegments.where('meetingId').equals(id).delete()
    await db.referenceFiles.where('meetingId').equals(id).delete()
    for (const s of segs) await db.transcriptionProgress.delete(s.id).catch(() => {})
    setMeetings((prev) => {
      const remaining = prev.filter((m) => m.id !== id)
      if (remaining.length === 0) {
        const fallback = createBlankMeeting()
        void db.meetings.put(fallback)
        setActiveMeetingId(fallback.id)
        return [fallback]
      }
      if (activeMeetingId === id) {
        setActiveMeetingId(remaining[0].id)
      }
      return remaining
    })
    showToast('已移除該會議與對應音檔、書面附件')
  }

  const handleClearDemos = async () => {
    const demoIds = meetings.filter((m) => m.isDemo).map((m) => m.id)
    if (!demoIds.length) return
    if (recorder.recordingMeetingId && demoIds.includes(recorder.recordingMeetingId)) {
      showToast('範例會議正在錄音，請先結束錄音再清除')
      return
    }
    for (const id of demoIds) {
      persistenceRef.current?.cancel(id)
      await db.meetings.delete(id)
      await db.audioSegments.where('meetingId').equals(id).delete()
      await db.referenceFiles.where('meetingId').equals(id).delete()
    }
    setPendingDeleteId(null)
    setMeetings((prev) => {
      const remaining = prev.filter((m) => !m.isDemo)
      if (remaining.length === 0) {
        const fallback = createBlankMeeting()
        void db.meetings.put(fallback)
        setActiveMeetingId(fallback.id)
        return [fallback]
      }
      if (demoIds.includes(activeMeetingId)) {
        setActiveMeetingId(remaining[0].id)
      }
      return remaining
    })
    showToast(`已移除 ${demoIds.length} 筆範例會議`)
  }

  const handleRestoreBackup = async (
    file: File,
    onProgress: (message: string) => void,
    password?: string
  ) => {
    if (recorder.isRecording) throw new Error('錄音進行中，請先結束錄音再還原備份')
    await persistenceRef.current?.flushAll()
    const result = await restoreBackup(file, onProgress, password)
    const allMeetings = await db.meetings.orderBy('updatedAt').reverse().toArray()
    setMeetings(allMeetings)
    setGlossary(await db.glossary.toArray())
    // The open meeting may have gained recordings or PDFs
    setAudioSegments(await db.audioSegments.where('meetingId').equals(activeId).sortBy('createdAt'))
    setReferenceFiles(await db.referenceFiles.where('meetingId').equals(activeId).sortBy('createdAt'))
    return result
  }

  const handleMediaCleared = useCallback((meetingId: string) => {
    if (meetingId !== activeIdRef.current) return
    setAudioSegments([])
    setReferenceFiles([])
  }, [])

  const handleClearAllLocalData = async () => {
    if (recorder.isRecording) {
      showToast('錄音進行中，請先結束錄音再清除資料')
      return
    }
    clearCachedGeminiFiles(settings.geminiApiKey)
    importAbortRef.current?.abort()
    pdfAbortRef.current?.abort()
    await clearAllSensitiveLocalData()
    const fresh = createBlankMeeting()
    await db.meetings.put(fresh)
    setMeetings([fresh])
    setActiveMeetingId(fresh.id)
    setAudioSegments([])
    setReferenceFiles([])
    setSettings({ ...DEFAULT_AI_SETTINGS })
    showToast('已清除此裝置內所有會議、錄音、PDF 與 API 金鑰')
  }

  const handleResetDemos = async () => {
    if (recorder.isRecording) {
      showToast('錄音進行中，請先結束錄音再載入範例')
      return
    }
    const demos = createDemoMeetings()
    await db.meetings.bulkPut(demos)
    const allMeetings = await db.meetings.orderBy('updatedAt').reverse().toArray()
    setMeetings(allMeetings)
    setActiveMeetingId(demos[0].id)
    setActiveTab('live')
    showToast('已重新載入兩組虛構會議範例！')
  }

  const handleToggleThemeQuick = () => {
    const nextTheme = (settings.theme || 'light') === 'dark' ? 'light' : 'dark'
    const next = { ...settings, theme: nextTheme as AISettings['theme'] }
    saveAISettings(next)
    setSettings(next)
  }

  const aiReady = hasConfiguredAIKey(settings)
  const hasDemoMeetings = useMemo(() => meetings.some((m) => m.isDemo), [meetings])

  const isBusy = recorder.isRecording || recorder.unsavedSegments.length > 0 || importJob !== null || pdfJob !== null
  if (appWindow.state === 'blocked' && !(ready && isBusy)) {
    return (
      <FullPageNotice title="MeetBrief 已在另一個視窗開啟">
        <p>
          同時在兩個視窗編輯會互相覆蓋內容。請回到原本的視窗使用；關閉它之後，這裡就會自動開啟。
        </p>
        <p>如果另一個視窗正在錄音，請勿在這裡繼續。</p>
        <button type="button" className="btn btn-secondary" onClick={appWindow.takeOver}>改在這個視窗使用</button>
      </FullPageNotice>
    )
  }

  if (bootError) {
    return (
      <FullPageNotice title="無法開啟本機資料庫">
        <p>
          請先重新載入。若仍無法開啟，請確認裝置還有儲存空間，且不是使用無痕模式。請勿清除瀏覽器資料，會議與錄音都存在裡面。
        </p>
        <p className="full-page-notice-detail">{bootError}</p>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>重新載入</button>
      </FullPageNotice>
    )
  }

  if (!ready || !activeMeeting) {
    return (
      <div style={{ display: 'flex', height: '100dvh', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-muted)' }}>
        正在載入議錄助手本地資料庫...
      </div>
    )
  }

  return (
    <div className="app-shell">
      {/* Mobile Sidebar Overlay */}
      <div
        className={`sidebar-overlay ${sidebarOpen ? 'open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      {/* Left Sidebar: Brand & Meeting List */}
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label="會議清單">
        <div className="sidebar-brand">
          <div className="brand-lockup">
            <img src="./pwa-192x192.png" alt="議錄助手圖示" className="brand-logo" />
            <div>
              <div className="brand-title">議錄助手 MeetBrief</div>
              <div className="brand-subtitle">即時轉譯 · 委員回覆助理</div>
            </div>
          </div>
          <button
            type="button"
            className="mobile-menu-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="關閉選單"
          >
            <X size={18} />
          </button>
        </div>

        <div className="sidebar-actions">
          <button
            id="btn-new-meeting"
            type="button"
            className="btn btn-primary"
            style={{ width: '100%' }}
            onClick={handleCreateMeeting}
          >
            <Plus size={16} />
            開啟新會議
          </button>
        </div>

        <div className="sidebar-section-label">
          <span>本地會議紀錄（{meetings.length}）</span>
          {hasDemoMeetings && (
            <button
              id="btn-clear-demos"
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ fontSize: 11, color: 'var(--ink-muted)', padding: '2px 6px' }}
              onClick={() => void handleClearDemos()}
              title="一次移除所有內建範例會議"
            >
              清除範例
            </button>
          )}
        </div>

        <div className="meeting-list">
          {meetings.map((m) => {
            const isRev = m.roleMode === 'reviewer'
            const totalItems = isRev ? (m.reviewerInquiries || []).length : m.questions.length
            const pending = isRev
              ? (m.reviewerInquiries || []).filter((i) => i.status === 'to-ask').length
              : m.questions.filter((q) => q.status !== 'answered').length
            const isActive = m.id === activeMeeting.id
            const isConfirming = pendingDeleteId === m.id
            return (
              <div key={m.id} className={`meeting-row ${isActive ? 'active' : ''}`}>
                <button
                  type="button"
                  className={`meeting-item ${isActive ? 'active' : ''}`}
                  onClick={() => {
                    setActiveMeetingId(m.id)
                    setPendingDeleteId(null)
                    setSidebarOpen(false)
                  }}
                >
                  <div className="meeting-item-title">{m.title}</div>
                  <div className="meeting-item-meta">
                    <span>{m.dateStr}</span>
                    <span>·</span>
                    <span>{isRev ? `委員 · ${totalItems} 提問` : `${totalItems} 條意見`}</span>
                    {pending > 0 && (
                      <span style={{ color: 'var(--danger)', fontWeight: 600 }}>
                        {isRev ? `待提 ${pending}` : `待回 ${pending}`}
                      </span>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  className="meeting-delete-btn"
                  onClick={(e) => {
                    e.stopPropagation()
                    setPendingDeleteId(isConfirming ? null : m.id)
                  }}
                  aria-label={`移除 ${m.title}`}
                  title="移除此會議"
                >
                  <Trash2 size={14} />
                </button>
                {isConfirming && (
                  <div className="meeting-confirm-bar">
                    <span style={{ fontWeight: 600 }}>確定移除？</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => setPendingDeleteId(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-xs"
                        onClick={() => void handleDeleteMeeting(m.id)}
                      >
                        確認移除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="ai-status-pill"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => {
              setActiveTab('settings')
              setSidebarOpen(false)
            }}
          >
            <span className={`status-dot ${aiReady ? 'ready' : 'local'}`} />
            <span style={{ flex: 1, fontWeight: 600 }}>
              {aiReady
                ? `AI 已連線（${settings.provider === 'gemini' ? settings.geminiModel : settings.openaiModel}）`
                : '本地離線模式（點擊填入 AI Key）'}
            </span>
          </button>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              id="btn-open-manual-sidebar"
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ flex: 1 }}
              onClick={() => {
                setManualModalOpen(true)
                setSidebarOpen(false)
              }}
            >
              <BookOpen size={14} />
              操作說明
            </button>
            <button
              id="btn-open-install-modal"
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ flex: 1 }}
              onClick={() => {
                setInstallModalOpen(true)
                setSidebarOpen(false)
              }}
            >
              <Download size={14} />
              {pwa.isInstalled ? '已安裝' : '安裝 App'}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="開啟會議清單"
            >
              <Menu size={18} />
            </button>
            <input
              id="input-meeting-title"
              aria-label="會議名稱"
              className="meeting-title-input"
              value={activeMeeting.title}
              onChange={(e) =>
                handleUpdateActiveMeeting((prev) => ({
                  ...prev,
                  title: e.target.value,
                  updatedAt: Date.now(),
                }))
              }
              placeholder="輸入會議名稱..."
            />
            <div className="role-switcher" role="group" aria-label="會議角色切換">
              <button
                id="btn-role-team"
                type="button"
                className={`role-switch-btn ${!isReviewerMode ? 'active-team' : ''}`}
                onClick={() => handleSwitchRoleMode('team')}
                title="專案團隊／簡報方模式：記錄委員意見並快速生成回覆小抄"
              >
                <Briefcase size={13} />
                專案團隊
              </button>
              <button
                id="btn-role-reviewer"
                type="button"
                className={`role-switch-btn ${isReviewerMode ? 'active-reviewer' : ''}`}
                onClick={() => handleSwitchRoleMode('reviewer')}
                title="審查委員模式：上傳 PDF 報告書預審、比對現場簡報提問並匯出委員意見單"
              >
                <ClipboardCheck size={13} />
                審查委員
              </button>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="主要功能切換">
            <button
              id="tab-live"
              type="button"
              className={`nav-tab ${activeTab === 'live' ? 'active' : ''}`}
              onClick={() => setActiveTab('live')}
            >
              <Mic size={15} />
              會議現場
              {pendingQuestionsCount > 0 && (
                <span className="tab-badge">{pendingQuestionsCount}</span>
              )}
            </button>
            <button
              id="tab-import"
              type="button"
              className={`nav-tab ${activeTab === 'import' ? 'active' : ''}`}
              onClick={() => setActiveTab('import')}
            >
              <FileAudio size={15} />
              {importJob ? `轉譯中 ${importJob.percent}%` : '匯入音檔'}
            </button>
            <button
              id="tab-minutes"
              type="button"
              className={`nav-tab ${activeTab === 'minutes' ? 'active' : ''}`}
              onClick={() => setActiveTab('minutes')}
            >
              <FileText size={15} />
              {pdfJob ? `PDF ${pdfJob.percent}%` : isReviewerMode ? '書面與意見單' : '紀錄與匯出'}
              {!pdfJob && referenceFiles.length > 0 && (
                <span className="tab-badge" style={{ background: 'var(--accent)' }}>
                  {referenceFiles.length}
                </span>
              )}
            </button>
            <button
              id="tab-settings"
              type="button"
              className={`nav-tab ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setActiveTab('settings')}
            >
              <Settings size={15} />
              設定與詞庫
            </button>
          </nav>

          <div className="topbar-right">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleToggleThemeQuick}
              title={settings.theme === 'dark' ? '切換為淺色主題' : '切換為簡報室深色護眼主題'}
              aria-label="切換淺色或深色主題"
            >
              {settings.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            <button
              id="btn-open-manual"
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setManualModalOpen(true)}
            >
              <BookOpen size={14} />
              操作說明
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setInstallModalOpen(true)}
            >
              <Download size={14} />
              安裝 App
            </button>
          </div>
        </header>

        {/* Safe PWA update banner (deferred whenever recording is active) */}
        {pwaUpdate.updateAvailable && !recorder.isRecording && (
          <div className="notice-banner info" role="status" style={{ alignItems: 'center', margin: '8px 18px 0' }}>
            <RefreshCw size={14} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1 }}>議錄助手有新版本可用，點擊更新以套用最新修復與功能（本機資料不會遺失）。</span>
            <button type="button" className="btn btn-primary btn-xs" onClick={pwaUpdate.applyUpdate}>
              立即更新
            </button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={pwaUpdate.dismissUpdate}>
              稍後
            </button>
          </div>
        )}

        {recorder.isRecording &&
          (activeTab !== 'live' || recorder.recordingMeetingId !== activeMeeting.id) && (
            <RecordingBar
              recorder={recorder}
              meetingTitle={recordingMeeting?.title || ''}
              onReturn={() => {
                if (recorder.recordingMeetingId) setActiveMeetingId(recorder.recordingMeetingId)
                setActiveTab('live')
              }}
            />
          )}

        {recorder.unsavedSegments.length > 0 && (
          <div className="notice-banner error" role="alert" style={{ alignItems: 'center' }}>
            <span style={{ flex: 1 }}>
              有 {recorder.unsavedSegments.length} 段錄音無法存入瀏覽器（可能是空間不足），關閉網頁後會遺失。請立即下載，並清理舊音檔。
            </span>
            <button type="button" className="btn btn-danger btn-sm" onClick={recorder.downloadUnsaved}>
              <Download size={14} />
              下載未存錄音
            </button>
          </div>
        )}

        {saveFailed && (
          <div className="notice-banner error" role="alert" style={{ alignItems: 'center' }}>
            <span style={{ flex: 1 }}>
              剛才的修改沒有存入這台裝置（可能是空間不足），關閉網頁後會遺失。請刪除不需要的錄音，再按「重新儲存」。
            </span>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() =>
                db.meetings.bulkPut(meetings).then(
                  () => {
                    persistenceRef.current?.clearFailures()
                    showToast('已重新儲存')
                  },
                  () => showToast('仍無法儲存，請先清出空間')
                )
              }
            >
              重新儲存
            </button>
          </div>
        )}

        {appWindow.state === 'blocked' && (
          <div className="notice-banner warning" role="alert">
            MeetBrief 已改在另一個視窗使用。請先在這裡完成錄音或轉譯，另一個視窗暫時不要編輯同一場會議。
          </div>
        )}

        {recorder.errorMessage && activeTab !== 'live' && (
          <div className="notice-banner error" role="alert">{recorder.errorMessage}</div>
        )}

        <main className="workspace-body">
          {activeTab === 'live' && (
            <LiveStudioView
              meeting={activeMeeting}
              audioSegments={audioSegments}
              audio={meetingAudio}
              referenceFiles={referenceFiles}
              settings={settings}
              glossary={activeGlossary}
              onUpdateMeeting={handleUpdateActiveMeeting}
              recorder={recorder}
              speakerName={getSpeaker(activeMeeting).name}
              speakerRole={getSpeaker(activeMeeting).role}
              onSpeakerChange={handleSpeakerChange}
              onStartRecording={handleStartRecording}
              liveAI={liveAIReady}
              liveStatus={liveStatus}
              onToggleLiveAI={handleToggleLiveAI}
              onLearnTerm={handleLearnTerm}
              onNotify={showToast}
              onGoToImport={() => setActiveTab('import')}
              onGoToDocs={() => setActiveTab('minutes')}
              onOpenParticipants={(tab = 'roster') => setParticipantsModalTab(tab)}
            />
          )}

          {activeTab === 'import' && (
            <Suspense fallback={LazyFallback}>
              <AudioImportView
                meeting={activeMeeting}
                audioSegments={audioSegments}
                settings={settings}
                glossary={activeGlossary}
                onUpdateMeeting={handleUpdateActiveMeeting}
                onCreateMeetingWithAudio={handleCreateMeetingWithAudio}
                onSegmentAdded={handleSegmentAdded}
                job={importJob}
                onJobChange={setImportJob}
                abortRef={importAbortRef}
                onCancelJob={() => importAbortRef.current?.abort()}
                note={importNotes[activeMeeting.id]}
                onNoteChange={handleImportNote}
                onSegmentDeleted={(id) =>
                  setAudioSegments((prev) => prev.filter((item) => item.id !== id))
                }
                onNotify={showToast}
                onGoToSettings={() => setActiveTab('settings')}
                onOpenParticipants={(tab = 'roster') => setParticipantsModalTab(tab)}
              />
            </Suspense>
          )}

          {activeTab === 'minutes' && (
            <Suspense fallback={LazyFallback}>
              <MinutesExportView
                meeting={activeMeeting}
                meetings={meetings}
                audio={meetingAudio}
                pdfJob={pdfJob}
                onPdfJobChange={setPdfJob}
                pdfAbortRef={pdfAbortRef}
                onCancelPdfJob={() => pdfAbortRef.current?.abort()}
                onUpdateMeetingById={updateMeetingById}
                onOpenMeeting={setActiveMeetingId}
                onCreateNextReview={() => void handleCreateNextReview()}
                onLearnTerm={handleLearnTerm}
                referenceFiles={referenceFiles}
                settings={settings}
                glossary={activeGlossary}
                onUpdateMeeting={handleUpdateActiveMeeting}
                onReferenceFileAdded={(file) => setReferenceFiles((prev) => [...prev, file])}
                onReferenceFileDeleted={(id) =>
                  setReferenceFiles((prev) => prev.filter((item) => item.id !== id))
                }
                onGoToLive={() => setActiveTab('live')}
                onNotify={showToast}
              />
            </Suspense>
          )}

          {activeTab === 'settings' && (
            <Suspense fallback={LazyFallback}>
              <SettingsGlossaryView
                settings={settings}
                glossary={glossary}
                meetings={meetings}
                onSettingsChange={setSettings}
                onGlossaryChange={setGlossary}
                activeMeeting={activeMeeting}
                isRecording={recorder.isRecording}
                onRestoreBackup={handleRestoreBackup}
                onMediaCleared={handleMediaCleared}
                onClearAllLocalData={handleClearAllLocalData}
                onResetDemos={handleResetDemos}
                onNotify={showToast}
              />
            </Suspense>
          )}
        </main>

        {/* Mobile Bottom Tab Bar */}
        <nav className="mobile-bottom-nav" aria-label="行動版導覽列">
          <button
            type="button"
            className={`mobile-nav-btn ${activeTab === 'live' ? 'active' : ''}`}
            onClick={() => setActiveTab('live')}
          >
            <Mic size={19} />
            <span>現場</span>
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${activeTab === 'import' ? 'active' : ''}`}
            onClick={() => setActiveTab('import')}
          >
            <FileAudio size={19} />
            <span>{importJob ? `轉譯 ${importJob.percent}%` : '匯入音檔'}</span>
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${activeTab === 'minutes' ? 'active' : ''}`}
            onClick={() => setActiveTab('minutes')}
          >
            <FileText size={19} />
            <span>{pdfJob ? `PDF ${pdfJob.percent}%` : isReviewerMode ? '書面意見' : '紀錄匯出'}</span>
          </button>
          <button
            type="button"
            className={`mobile-nav-btn ${activeTab === 'settings' ? 'active' : ''}`}
            onClick={() => setActiveTab('settings')}
          >
            <Settings size={19} />
            <span>設定詞庫</span>
          </button>
        </nav>
      </div>

      {/* Participant Roster & Batch Rename Modal */}
      {participantsModalTab && (
        <Suspense fallback={null}>
          <ParticipantsModal
            meeting={activeMeeting}
            initialTab={participantsModalTab}
            audioSegments={audioSegments}
            settings={settings}
            onUpdateMeeting={handleUpdateActiveMeeting}
            onNotify={showToast}
            onClose={() => setParticipantsModalTab(null)}
          />
        </Suspense>
      )}

      {/* Built-in User Manual Modal */}
      {manualModalOpen && (
        <Suspense fallback={null}>
          <UserManualModal
            onClose={() => setManualModalOpen(false)}
            onOpenInstallModal={() => setInstallModalOpen(true)}
          />
        </Suspense>
      )}

      {/* PWA Cross-Platform Install Modal */}
      {installModalOpen && (
        <Suspense fallback={null}>
          <InstallModal
            canDirectInstall={pwa.canDirectInstall}
            isInstalled={pwa.isInstalled}
            onDirectInstall={pwa.promptInstall}
            onClose={() => setInstallModalOpen(false)}
          />
        </Suspense>
      )}

      {/* Toast Notification */}
      {toastMsg && (
        <div className="toast" role="status">
          <CheckCircle2 size={16} style={{ flexShrink: 0, color: '#6EE7B7' }} />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  )
}
