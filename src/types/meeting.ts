export type MeetingType = '審查會議' | '府內工作會議' | '內部討論' | '簡報說明會' | '其他會議'

export type SpeakerRole =
  | '審查委員'
  | '主席／長官'
  | '業務單位'
  | '我方團隊'
  | '團隊旁白'
  | '未指定'

export type QuestionStatus = 'pending' | 'answered' | 'followup'

export type QuestionCategory =
  | '數據核對'
  | '法規更新'
  | '章節缺漏'
  | '評分修正'
  | '經費期程'
  | '政策方向'
  | '現場協調'
  | '一般意見'

export interface TranscriptEntry {
  id: string
  timestampSec: number
  speaker: string
  role: SpeakerRole
  text: string
  source: 'web-speech' | 'ai-audio' | 'manual'
  isRefined?: boolean
  /** Corrected by hand. */
  isEdited?: boolean
  /** Recording this line was transcribed from. */
  segmentId?: string
}

export interface CommitteeQuestion {
  id: string
  orderNo: number
  timestampSec: number
  speaker: string
  category: QuestionCategory
  pageRef: string
  regulationRef: string
  questionText: string
  teamHint: string
  spokenReplyDraft: string
  formalResponse: string
  revisedPage: string
  owner: string
  status: QuestionStatus
  createdAt: number
  /** Words from the transcript this rests on, as given by the AI; undefined for items written by hand. */
  sourceQuote?: string
  /** Settled for the whole case, unlike status, which is about this one meeting. */
  closed?: boolean
  followUps?: CaseFollowUp[]
}

export type FollowUpResult = '已回應' | '部分回應' | '未提及'

/** How a later meeting of the same case dealt with an opinion. */
export interface CaseFollowUp {
  meetingId: string
  result: FollowUpResult
  quote: string
  note: string
}

export interface ActionItem {
  id: string
  horizon: '短期' | '中期' | '長期' | '立即辦理'
  task: string
  owner: string
  dueDate: string
  done: boolean
}

export interface MeetingSummary {
  executiveSummary: string
  keyDecisions: string[]
  /** Decision text → the words it rests on. */
  decisionQuotes?: Record<string, string>
  policyHighlights: string[]
  actionItems: ActionItem[]
  updatedAt: number
}

export type AppRoleMode = 'team' | 'reviewer'

export type ReviewerCategory =
  | '數據矛盾'
  | '法規過舊'
  | '架構缺漏'
  | '執行風險'
  | '經費效益'
  | '設計合理性'
  | '一般疑問'

export type ReviewSeverity = '高' | '中' | '低'

export type ReviewerInquiryStatus = 'to-ask' | 'asked' | 'resolved'

export interface ReviewerInquiry {
  id: string
  orderNo: number
  timestampSec: number
  source: 'pre-review' | 'live-cross-check' | 'manual'
  category: ReviewerCategory
  severity: ReviewSeverity
  pageRef: string
  evidenceGap: string
  questionDraft: string
  formalComment: string
  presenterReply: string
  status: ReviewerInquiryStatus
  createdAt: number
  closed?: boolean
  followUps?: CaseFollowUp[]
}

export type ReferenceDocKind = '報告書' | '簡報' | '法規／附錄' | '其他資料'

export interface ReferenceFileRecord {
  id: string
  meetingId: string
  fileName: string
  mimeType: string
  docKind: ReferenceDocKind
  sizeBytes: number
  createdAt: number
  blob: Blob
}

export interface ReferenceDoc {
  id: string
  title: string
  content: string
  addedAt: number
  /** Set when this is the AI's page-by-page digest of an uploaded PDF. */
  sourceFileId?: string
}

export interface Participant {
  id: string
  name: string
  role: SpeakerRole
  voiceHint?: string
}

export interface ParticipantPreset {
  id: string
  name: string
  expectedCount: number
  participants: Participant[]
  /** Vocabulary, place and type usual for this agency. */
  terms?: string[]
  location?: string
  meetingType?: MeetingType
}

export interface Meeting {
  id: string
  title: string
  projectCode: string
  meetingType: MeetingType
  location: string
  dateStr: string
  createdAt: number
  updatedAt: number
  durationSec: number
  isDemo?: boolean
  roleMode?: AppRoleMode
  expectedParticipantCount?: number
  participants?: Participant[]
  /** Vocabulary for this meeting or agency, on top of the shared glossary. */
  terms?: string[]
  /** Items of the check list a person has verified. */
  checkedKeys?: string[]
  transcript: TranscriptEntry[]
  questions: CommitteeQuestion[]
  reviewerInquiries?: ReviewerInquiry[]
  summary: MeetingSummary
  referenceDocs: ReferenceDoc[]
}

export interface AudioSegmentRecord {
  id: string
  meetingId: string
  fileName: string
  mimeType: string
  sizeBytes: number
  durationSec: number
  offsetSec: number
  createdAt: number
  /** 'live-chunk' = one-minute files written by versions before continuous recording. */
  source: 'live-recording' | 'live-chunk' | 'imported-file'
  blob: Blob
}

/** Crash-safety copy of a recording in progress; removed once the full file is stored. */
export interface RecordingChunk {
  key?: number
  recordingId: string
  meetingId: string
  seq: number
  offsetSec: number
  elapsedSec: number
  mimeType: string
  createdAt: number
  blob: Blob
}

export interface GlossaryTerm {
  id: string
  term: string
  /** Misrecognitions that are always safe to replace automatically. */
  aliases: string[]
  /** Misrecognitions that are also ordinary wording; only given to the AI to judge in context. */
  contextAliases?: string[]
  category: string
  note?: string
}

export interface TranscriptionProgressRecord {
  segmentId: string
  finishedPieces: number[]
  updatedAt: number
}

export type AIProvider = 'gemini' | 'openai-compatible'

export type ApiKeyStorageMode = 'local' | 'session'
export type ThemeMode = 'light' | 'dark' | 'system'

export interface AISettings {
  provider: AIProvider
  geminiApiKey: string
  geminiModel: string
  openaiApiKey: string
  openaiBaseUrl: string
  openaiModel: string
  autoExtractIntervalMin: number
  speakerDefaultRole: SpeakerRole
  organizationName: string
  /** Send meeting audio to the AI while recording. Off until the user turns it on. */
  liveAI: boolean
  /** Where API keys are stored: persistent localStorage or tab-only sessionStorage. */
  apiKeyStorage?: ApiKeyStorageMode
  /** Preferred microphone deviceId (empty = system default). */
  micDeviceId?: string
  /** Conference room far-field mode: disables aggressive browser AEC/NS that clips distant voices. */
  farFieldMode?: boolean
  /** UI color theme (useful in dim projector rooms). */
  theme?: ThemeMode
  /** Export Word opinion tables in A4 landscape orientation for wider columns. */
  docxLandscape?: boolean
}

export type ActiveTab = 'live' | 'import' | 'minutes' | 'settings'
