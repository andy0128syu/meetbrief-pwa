import Dexie, { type Table } from 'dexie'
import type {
  AISettings,
  AudioSegmentRecord,
  GlossaryTerm,
  Meeting,
  Participant,
  ParticipantPreset,
  RecordingChunk,
  ReferenceFileRecord,
  TranscriptionProgressRecord,
} from '../types/meeting'
import { isOfficialOpenAI } from '../services/openaiTranscription'
import { formatLocalDate } from '../utils/format'

class MeetBriefDB extends Dexie {
  meetings!: Table<Meeting, string>
  audioSegments!: Table<AudioSegmentRecord, string>
  glossary!: Table<GlossaryTerm, string>
  referenceFiles!: Table<ReferenceFileRecord, string>
  recordingChunks!: Table<RecordingChunk, number>
  transcriptionProgress!: Table<TranscriptionProgressRecord, string>

  constructor() {
    super('MeetBriefLocalDB')
    this.version(1).stores({
      meetings: 'id, updatedAt, dateStr, meetingType',
      audioSegments: 'id, meetingId, createdAt, source',
      glossary: 'id, term, category',
    })
    this.version(2).stores({
      meetings: 'id, updatedAt, dateStr, meetingType',
      audioSegments: 'id, meetingId, createdAt, source',
      glossary: 'id, term, category',
      referenceFiles: 'id, meetingId, createdAt, docKind',
    })
    this.version(3).stores({ recordingChunks: '++key, recordingId' })
    this.version(4).stores({ transcriptionProgress: 'segmentId, updatedAt' })
  }
}

export const db = new MeetBriefDB()

export const DEFAULT_AI_SETTINGS: AISettings = {
  provider: 'gemini',
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  openaiApiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiModel: 'gpt-6-luna',
  autoExtractIntervalMin: 0,
  speakerDefaultRole: '審查委員',
  organizationName: '專案顧問團隊',
  liveAI: false,
  apiKeyStorage: 'local',
  micDeviceId: '',
  farFieldMode: false,
  theme: 'light',
  docxLandscape: true,
}

const SETTINGS_STORAGE_KEY = 'meetbrief_ai_settings_v1'
const SESSION_KEYS_STORAGE_KEY = 'meetbrief_ai_session_keys_v1'
const PRESETS_STORAGE_KEY = 'meetbrief_participant_presets_v1'

const RETIRED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3.5-flash',
])

// OpenAI shuts these down on 2027-01-14; self-hosted servers may still use any name
const RETIRED_OPENAI_MODELS = new Set(['gpt-4o-mini', 'gpt-4o-mini-2024-07-18'])

export const DEFAULT_PARTICIPANTS: Participant[] = [
  { id: 'p-1', name: '主席／長官', role: '主席／長官', voiceHint: '負責開場主持與點名委員發言' },
  { id: 'p-2', name: '審查委員 A', role: '審查委員', voiceHint: '男聲，逐點提出計畫書與數據意見' },
  { id: 'p-3', name: '審查委員 B', role: '審查委員', voiceHint: '女聲，關注法規或環境規劃' },
  { id: 'p-4', name: '我方主答', role: '我方團隊', voiceHint: '簡報與統一回覆委員提問' },
  { id: 'p-5', name: '專案同事（旁白）', role: '團隊旁白', voiceHint: '靠近麥克風低聲討論或補充線索' },
]

export const DEFAULT_PARTICIPANT_PRESETS: ParticipantPreset[] = [
  {
    id: 'preset-review',
    name: '公部門審查會議（標準 5 人）',
    expectedCount: 5,
    participants: DEFAULT_PARTICIPANTS,
  },
  {
    id: 'preset-internal',
    name: '內部工作／副總討論（4 人）',
    expectedCount: 4,
    participants: [
      { id: 'pi-1', name: '副總／主管', role: '主席／長官', voiceHint: '男聲，主導方向與期程要求' },
      { id: 'pi-2', name: '計畫主持人', role: '我方團隊', voiceHint: '報告進度與技術問題' },
      { id: 'pi-3', name: '交通模型組', role: '我方團隊', voiceHint: '說明 OD表、指派與數據分析' },
      { id: 'pi-4', name: '報告彙整組', role: '團隊旁白', voiceHint: '靠近麥克風記錄待辦與頁碼' },
    ],
  },
]

export function loadParticipantPresets(): ParticipantPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY)
    if (!raw) return DEFAULT_PARTICIPANT_PRESETS
    const parsed = JSON.parse(raw) as ParticipantPreset[]
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : DEFAULT_PARTICIPANT_PRESETS
  } catch {
    return DEFAULT_PARTICIPANT_PRESETS
  }
}

export function saveParticipantPresets(presets: ParticipantPreset[]): void {
  localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets))
}

export function loadAISettings(): AISettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    const merged = raw
      ? ({ ...DEFAULT_AI_SETTINGS, ...JSON.parse(raw) } as AISettings)
      : { ...DEFAULT_AI_SETTINGS }

    if (merged.apiKeyStorage === 'session') {
      try {
        const sessionRaw = sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY)
        if (sessionRaw) {
          const keys = JSON.parse(sessionRaw) as { geminiApiKey?: string; openaiApiKey?: string }
          merged.geminiApiKey = keys.geminiApiKey ?? ''
          merged.openaiApiKey = keys.openaiApiKey ?? ''
        } else {
          merged.geminiApiKey = ''
          merged.openaiApiKey = ''
        }
      } catch {
        merged.geminiApiKey = ''
        merged.openaiApiKey = ''
      }
    }

    let changed = false
    if (!merged.geminiModel || RETIRED_GEMINI_MODELS.has(merged.geminiModel)) {
      merged.geminiModel = DEFAULT_AI_SETTINGS.geminiModel
      changed = true
    }
    if (isOfficialOpenAI(merged.openaiBaseUrl) && RETIRED_OPENAI_MODELS.has(merged.openaiModel)) {
      merged.openaiModel = DEFAULT_AI_SETTINGS.openaiModel
      changed = true
    }
    if (changed && raw) {
      saveAISettings(merged)
    }
    return merged
  } catch {
    return { ...DEFAULT_AI_SETTINGS }
  }
}

export function saveAISettings(settings: AISettings): void {
  if (settings.apiKeyStorage === 'session') {
    const withoutKeys: AISettings = { ...settings, geminiApiKey: '', openaiApiKey: '' }
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(withoutKeys))
    try {
      sessionStorage.setItem(
        SESSION_KEYS_STORAGE_KEY,
        JSON.stringify({ geminiApiKey: settings.geminiApiKey, openaiApiKey: settings.openaiApiKey })
      )
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
  } else {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    try {
      sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
}

export interface StorageUsageSummary {
  usageBytes: number
  quotaBytes: number
  persisted: boolean | null
  byMeeting: Record<string, { audioBytes: number; audioCount: number; pdfBytes: number; pdfCount: number }>
  totalMediaBytes: number
}

export async function getStorageUsageSummary(): Promise<StorageUsageSummary> {
  const [estimate, persisted, audioList, pdfList] = await Promise.all([
    navigator.storage?.estimate?.().catch(() => ({ usage: 0, quota: 0 })) ?? Promise.resolve({ usage: 0, quota: 0 }),
    navigator.storage?.persisted?.().catch(() => null) ?? Promise.resolve(null),
    db.audioSegments.toArray().catch(() => [] as AudioSegmentRecord[]),
    db.referenceFiles.toArray().catch(() => [] as ReferenceFileRecord[]),
  ])
  const byMeeting: StorageUsageSummary['byMeeting'] = {}
  let totalMediaBytes = 0
  const ensure = (id: string) => {
    if (!byMeeting[id]) byMeeting[id] = { audioBytes: 0, audioCount: 0, pdfBytes: 0, pdfCount: 0 }
    return byMeeting[id]
  }
  for (const seg of audioList) {
    const bytes = seg.sizeBytes || seg.blob?.size || 0
    const row = ensure(seg.meetingId)
    row.audioBytes += bytes
    row.audioCount += 1
    totalMediaBytes += bytes
  }
  for (const rf of pdfList) {
    const bytes = rf.sizeBytes || rf.blob?.size || 0
    const row = ensure(rf.meetingId)
    row.pdfBytes += bytes
    row.pdfCount += 1
    totalMediaBytes += bytes
  }
  return {
    usageBytes: estimate.usage ?? totalMediaBytes,
    quotaBytes: estimate.quota ?? 0,
    persisted,
    byMeeting,
    totalMediaBytes,
  }
}

/** Deletes audio & PDF blobs for one meeting while keeping transcript, questions, and summary intact. */
export async function clearMeetingMedia(meetingId: string): Promise<{ deletedAudio: number; deletedPdfs: number }> {
  let deletedAudio = 0
  let deletedPdfs = 0
  await db.transaction('rw', db.audioSegments, db.referenceFiles, db.transcriptionProgress, async () => {
    const segs = await db.audioSegments.where('meetingId').equals(meetingId).toArray()
    deletedAudio = await db.audioSegments.where('meetingId').equals(meetingId).delete()
    deletedPdfs = await db.referenceFiles.where('meetingId').equals(meetingId).delete()
    for (const s of segs) await db.transcriptionProgress.delete(s.id)
  })
  return { deletedAudio, deletedPdfs }
}

/** Wipes all local meetings, recordings, PDFs, presets, and API keys (for shared meeting-room computers). */
export async function clearAllSensitiveLocalData(): Promise<void> {
  await db.transaction(
    'rw',
    [db.meetings, db.audioSegments, db.referenceFiles, db.recordingChunks, db.transcriptionProgress],
    async () => {
      await db.meetings.clear()
      await db.audioSegments.clear()
      await db.referenceFiles.clear()
      await db.recordingChunks.clear()
      await db.transcriptionProgress.clear()
    }
  )
  try {
    localStorage.removeItem(SETTINGS_STORAGE_KEY)
    sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY)
  } catch {
    // ignore
  }
}

export const DEFAULT_GLOSSARY: GlossaryTerm[] = [
  // 機關單位與專案編制
  { id: 'g-1', term: '國土署', aliases: ['國土數', '國土處'], category: '機關單位', note: '內政部國土管理署' },
  { id: 'g-2', term: '總顧', aliases: ['總古'], contextAliases: ['總股', '總故'], category: '角色編制', note: '人行環境或專案總顧問' },
  { id: 'g-3', term: '督工組', aliases: ['讀工組', '都工組'], category: '機關單位', note: '工程督導相關組室' },
  { id: 'g-14', term: '人行總顧問', aliases: ['人行總股'], category: '計畫名稱' },
  { id: 'g-15', term: '道協', aliases: [], contextAliases: ['導協', '道斜'], category: '機關單位', note: '中華道路協會' },
  { id: 'g-16', term: '遠通', aliases: [], contextAliases: ['遠通電收'], category: '合作單位' },
  { id: 'g-17', term: '城鄉局', aliases: ['成鄉局', '城香局'], contextAliases: ['城鄉發展局'], category: '機關單位', note: '新北市政府城鄉發展局' },
  { id: 'g-18', term: '副局長', aliases: ['付局長'], contextAliases: ['副局'], category: '角色編制' },
  { id: 'g-19', term: '嘉義縣人力發展所', aliases: ['嘉縣人發所'], contextAliases: ['人力發展所'], category: '機關單位' },
  { id: 'g-20', term: 'R112', aliases: ['阿112', 'R一一二'], category: '專案案號' },
  { id: 'g-21', term: 'R118', aliases: ['阿118', 'R一一八'], category: '專案案號' },

  // 計畫名稱與法規標準
  { id: 'g-4', term: '生活圈交通系統建設計畫', aliases: ['生活圈交通建設'], contextAliases: ['生活圈計畫'], category: '計畫名稱' },
  { id: 'g-5', term: '國土空間發展策略計畫', aliases: [], contextAliases: ['國土空間發展計畫'], category: '計畫名稱' },
  { id: 'g-6', term: '道路交通標誌標線號誌設置規則', aliases: ['標誌標線號誌規則', '交通標誌規則'], category: '法規標準', note: '留意 114 年最新版本' },
  { id: 'g-7', term: '申請跨河構造物審核要點', aliases: ['跨河構造物要點', '跨河審核要點'], category: '法規標準', note: '留意 113 年 1 月版本' },
  { id: 'g-12', term: '因地制宜', aliases: ['因地自宜'], category: '政策用語' },
  { id: 'g-13', term: '短中長期計畫目標', aliases: [], contextAliases: ['短中長期目標'], category: '審查架構' },

  // 工程標的與道路編號
  { id: 'g-8', term: '八掌二橋', aliases: ['八長二橋', '巴掌二橋'], category: '工程標的' },
  { id: 'g-9', term: '嘉68', aliases: ['嘉六八'], contextAliases: ['加68', '家68'], category: '道路編號' },
  { id: 'g-10', term: '嘉31', aliases: ['嘉三一'], contextAliases: ['加31'], category: '道路編號' },
  { id: 'g-22', term: '中和交流道', aliases: ['中合交流道'], category: '工程標的' },
  { id: 'g-23', term: '市道', aliases: [], contextAliases: ['事道', '四道'], category: '道路編號', note: '如市道 143 / 市道 113' },

  // 交通運輸模型與數據評估
  { id: 'g-11', term: '現況交通量', aliases: ['現況交量'], category: '交通評估', note: '服務水準等級 A–F' },
  { id: 'g-24', term: 'OD表', aliases: ['歐弟表', '歐迪表', 'OD標', '歐D表'], category: '交通模型', note: '旅次起迄矩陣表 (Origin-Destination)' },
  { id: 'g-25', term: '區心', aliases: ['區星'], contextAliases: ['區新', '去心'], category: '交通模型', note: '交通分析分區中心點 (Centroid)' },
  { id: 'g-26', term: '指派', aliases: ['紙派'], contextAliases: ['只派'], category: '交通模型', note: '路網交通量指派 (Traffic Assignment)' },
  { id: 'g-27', term: '迭代', aliases: ['跌代', '疊帶', '疊代'], category: '交通模型', note: '模型迭代收斂平衡' },
  { id: 'g-28', term: '模型推估', aliases: ['模型推骨'], contextAliases: ['模式推估'], category: '交通模型' },
  { id: 'g-29', term: '自然成長', aliases: [], contextAliases: ['自然成長率'], category: '交通模型', note: '人口與旅次自然成長基準' },
  { id: 'g-30', term: '聯外線', aliases: ['連外線'], category: '交通模型', note: '對外聯外路網／區內線對照' },

  // 道路幾何設計與橋梁工程
  { id: 'g-31', term: '套圖', aliases: ['套土', '套徒', '透圖'], category: '設計圖資', note: '地籍與現況圖資套疊確認' },
  { id: 'g-32', term: '槽化', aliases: ['曹化'], contextAliases: ['草化'], category: '道路設計', note: '路口槽化島／槽化標線' },
  { id: 'g-33', term: '漸變線', aliases: ['建變線', '見面線'], contextAliases: ['漸變段'], category: '道路設計', note: '車道加寬或匯入漸變段' },
  { id: 'g-34', term: '轉彎軌跡', aliases: ['轉灣軌跡', '轉彎軌機'], category: '道路設計', note: '設計車輛掃掠軌跡檢核' },
  { id: 'g-35', term: '匯入', aliases: ['繪入'], contextAliases: ['會入'], category: '道路設計', note: '匝道或支線匯入主線' },
  { id: 'g-36', term: '既有橋梁', aliases: ['既由橋梁', '既有橋樑'], category: '橋梁工程' },
  { id: 'g-37', term: '局部加蓋', aliases: [], contextAliases: ['局部加蓋處理'], category: '橋梁工程', note: '橋面或溝渠局部加蓋銜接' },

  // 都市計畫、用地與專案管理
  { id: 'g-38', term: '都計內', aliases: ['都記內'], contextAliases: ['都計區內'], category: '都市計畫', note: '都市計畫區內（對照：都計外）' },
  { id: 'g-39', term: '都計外', aliases: ['都記外'], contextAliases: ['都計區外'], category: '都市計畫', note: '非都市土地範圍' },
  { id: 'g-40', term: '用地取得', aliases: ['用第取得'], category: '土地權責', note: '拆遷與公私有地徵收協議' },
  { id: 'g-41', term: '先規', aliases: ['鮮規'], contextAliases: ['先歸'], category: '計畫階段', note: '先期規劃階段' },
  { id: 'g-42', term: '河川地', aliases: ['合川地', '何川地'], category: '土地權責' },
  { id: 'g-43', term: 'Lessons Learned', aliases: ['listen learn', 'lesson learn'], category: '專案管理', note: '專案經驗回饋與檢討事項' },
]

/**
 * Earlier versions auto-replaced aliases that are also ordinary wording
 * (e.g. 「增加31萬」→「增嘉31萬」). Moves those out of the automatic list for
 * built-in terms already stored on the device or inside an old backup.
 */
export function migrateGlossaryTerm(term: GlossaryTerm): GlossaryTerm {
  const risky = DEFAULT_GLOSSARY.find((g) => g.id === term.id && g.term === term.term)?.contextAliases
  if (!risky || !term.aliases.some((a) => risky.includes(a))) return term
  return {
    ...term,
    aliases: term.aliases.filter((a) => !risky.includes(a)),
    contextAliases: [...new Set([...(term.contextAliases || []), ...risky])],
  }
}

export function createDemoMeetings(): Meeting[] {
  const now = Date.now()
  const today = formatLocalDate()
  const minutesAgo = (min: number) => now - min * 60 * 1000

  // Entirely fictional: places, agencies, regulations, figures and dialogue are invented.
  const demo1: Meeting = {
    id: 'demo-fictional-walkway',
    title: '【虛構範例】青禾市星河路人行環境改善審查會議',
    projectCode: '示範案 A',
    meetingType: '審查會議',
    location: '示範會議室（內容純屬虛構）',
    dateStr: today,
    createdAt: minutesAgo(60),
    updatedAt: minutesAgo(30),
    durationSec: 1500,
    isDemo: true,
    referenceDocs: [
      {
        id: 'ref-1',
        title: '簡報前準備重點（虛構）',
        content:
          '1. 星河路全長 1.2 公里，規劃人行道淨寬 2.5 公尺，報告書圖 4-2 仍為舊版 2.0 公尺。\n2. 行人流量調查於平日與假日各一天辦理，假日尖峰每小時 860 人次。\n3. 植栽維護費每年 48 萬元，由青禾市公園管理隊編列。',
        addedAt: minutesAgo(120),
      },
    ],
    transcript: [
      {
        id: 't-101',
        timestampSec: 120,
        speaker: '主席／長官',
        role: '主席／長官',
        text: '簡報到這裡，接下來請委員提供意見，先請審查委員 A。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-102',
        timestampSec: 140,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第一點，報告書第 22 頁寫人行道淨寬 2.5 公尺，但圖 4-2 標示是 2.0 公尺，請確認哪一個正確。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-103',
        timestampSec: 165,
        speaker: '專案同事（旁白）',
        role: '團隊旁白',
        text: '圖 4-2 是舊圖，新版已經改成 2.5 公尺了。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-104',
        timestampSec: 180,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第二點，第 31 頁引用的「青禾市人行空間設計準則」是舊版，請更新為最新版本並檢查設計是否符合。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-105',
        timestampSec: 240,
        speaker: '審查委員 B',
        role: '審查委員',
        text: '我補充一點，報告沒有說明完工後植栽由誰維護、經費多少，請補充維護管理章節。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-106',
        timestampSec: 265,
        speaker: '專案同事（旁白）',
        role: '團隊旁白',
        text: '維護費用已經跟公園管理隊談好，一年 48 萬元，只是還沒寫進報告。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-107',
        timestampSec: 300,
        speaker: '審查委員 B',
        role: '審查委員',
        text: '另外施工期間沿線商家的出入動線要怎麼維持，建議列出分段施工的期程。',
        source: 'ai-audio',
        isRefined: true,
      },
    ],
    questions: [
      {
        id: 'q-101',
        orderNo: 1,
        timestampSec: 140,
        speaker: '審查委員 A',
        category: '數據核對',
        pageRef: 'P.22、圖 4-2',
        regulationRef: '',
        questionText: '報告書第 22 頁人行道淨寬 2.5 公尺與圖 4-2 標示 2.0 公尺不一致，請確認並修正。',
        teamHint: '旁白線索：圖 4-2 為舊圖，新版已改為 2.5 公尺。',
        spokenReplyDraft:
          '感謝委員指正。人行道淨寬以第 22 頁的 2.5 公尺為準，圖 4-2 誤用了舊版圖面。我們會在修正版更換圖面，並重新檢查全書尺寸標示。',
        formalResponse: '遵照辦理。人行道淨寬為 2.5 公尺，將更換圖 4-2 並複核全書尺寸標示。',
        revisedPage: '圖 4-2',
        owner: '設計組',
        status: 'pending',
        createdAt: minutesAgo(50),
      },
      {
        id: 'q-102',
        orderNo: 2,
        timestampSec: 180,
        speaker: '審查委員 A',
        category: '法規更新',
        pageRef: 'P.31',
        regulationRef: '青禾市人行空間設計準則（虛構）',
        questionText: '第 31 頁引用之設計準則為舊版，請更新並檢核設計內容是否符合。',
        teamHint: '',
        spokenReplyDraft:
          '謝謝委員提醒。我們會將第 31 頁更新為最新版準則，並製作逐條檢核表，確認目前設計是否符合規定。',
        formalResponse: '遵照辦理。將更新引用版本，並於附錄增列設計準則檢核表。',
        revisedPage: 'P.31、附錄二',
        owner: '法規組',
        status: 'answered',
        createdAt: minutesAgo(49),
      },
      {
        id: 'q-103',
        orderNo: 3,
        timestampSec: 240,
        speaker: '審查委員 B',
        category: '章節缺漏',
        pageRef: '維護管理章節',
        regulationRef: '',
        questionText: '報告未說明完工後植栽維護單位與經費，請補充維護管理章節。',
        teamHint: '旁白線索：已與公園管理隊談妥，每年維護費 48 萬元，尚未寫入報告。',
        spokenReplyDraft:
          '感謝委員建議。植栽維護將由青禾市公園管理隊負責，每年經費約 48 萬元，我們會在修正版增列維護管理章節，說明分工與經費來源。',
        formalResponse: '遵照辦理。將增列維護管理章節，載明維護單位、年度經費及巡檢頻率。',
        revisedPage: '第六章',
        owner: '報告彙整組',
        status: 'pending',
        createdAt: minutesAgo(48),
      },
      {
        id: 'q-104',
        orderNo: 4,
        timestampSec: 300,
        speaker: '審查委員 B',
        category: '經費期程',
        pageRef: '施工計畫',
        regulationRef: '',
        questionText: '請說明施工期間沿線商家出入動線，並列出分段施工期程。',
        teamHint: '',
        spokenReplyDraft: '',
        formalResponse: '',
        revisedPage: '',
        owner: '施工規劃組',
        status: 'pending',
        createdAt: minutesAgo(47),
      },
    ],
    reviewerInquiries: [
      {
        id: 'ri-101',
        orderNo: 1,
        timestampSec: 0,
        source: 'pre-review',
        category: '數據矛盾',
        severity: '高',
        pageRef: 'P.22、圖 4-2',
        evidenceGap: '內文載明人行道淨寬 2.5 公尺，圖 4-2 卻標示 2.0 公尺。',
        questionDraft: '第一點，請說明人行道淨寬究竟是 2.5 公尺還是 2.0 公尺，後續經費估算又是採用哪一個數字？',
        formalComment: '人行道淨寬於內文與圖 4-2 不一致，請確認後修正，並檢核工程經費估算基準。',
        presenterReply: '簡報單位說明：以 2.5 公尺為準，圖 4-2 為舊版圖面，將更換。',
        status: 'asked',
        createdAt: minutesAgo(80),
      },
      {
        id: 'ri-102',
        orderNo: 2,
        timestampSec: 0,
        source: 'pre-review',
        category: '執行風險',
        severity: '中',
        pageRef: '施工計畫',
        evidenceGap: '報告未說明施工期間商家出入動線與分段施工方式。',
        questionDraft: '第二點，施工期間沿線商家如何維持出入？請補充分段施工期程與溝通機制。',
        formalComment: '請補充分段施工期程、商家出入動線維持方式及施工前溝通計畫。',
        presenterReply: '',
        status: 'to-ask',
        createdAt: minutesAgo(79),
      },
    ],
    summary: {
      executiveSummary:
        '（虛構範例）本次會議審查星河路人行環境改善規劃，委員共提出 4 項意見，包含人行道淨寬圖文不一致、設計準則版本過舊、缺少維護管理章節，以及施工期間商家動線與期程。',
      keyDecisions: [
        '人行道淨寬統一為 2.5 公尺，並更換圖 4-2。',
        '增列維護管理章節與設計準則檢核表。',
        '補充分段施工期程後提送修正版。',
      ],
      policyHighlights: ['施工前應與沿線商家完成溝通。'],
      actionItems: [
        { id: 'a-1', horizon: '立即辦理', task: '更換圖 4-2 並複核全書尺寸標示', owner: '設計組', dueDate: '會後 2 日內', done: false },
        { id: 'a-2', horizon: '短期', task: '撰寫維護管理章節', owner: '報告彙整組', dueDate: '會後 5 日內', done: false },
        { id: 'a-3', horizon: '短期', task: '製作設計準則檢核表', owner: '法規組', dueDate: '會後 5 日內', done: true },
      ],
      updatedAt: minutesAgo(30),
    },
  }

  const demo2: Meeting = {
    id: 'demo-fictional-shuttle',
    title: '【虛構範例】雲杉縣假日接駁公車期末審查',
    projectCode: '示範案 B',
    meetingType: '審查會議',
    location: '示範會議室（內容純屬虛構）',
    dateStr: today,
    createdAt: minutesAgo(24 * 60),
    updatedAt: minutesAgo(12 * 60),
    durationSec: 2400,
    isDemo: true,
    referenceDocs: [],
    transcript: [
      {
        id: 't-201',
        timestampSec: 1800,
        speaker: '主席／長官',
        role: '主席／長官',
        text: '試辦三個月的搭乘率有成長，不過平均每班只有 14 人，請說明後續要怎麼調整班次。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-202',
        timestampSec: 1840,
        speaker: '主席／長官',
        role: '主席／長官',
        text: '建議把改善措施分成短期、中期、長期三個階段，並且訂出可以追蹤的指標。',
        source: 'ai-audio',
        isRefined: true,
      },
    ],
    questions: [
      {
        id: 'q-201',
        orderNo: 1,
        timestampSec: 1840,
        speaker: '主席／長官',
        category: '政策方向',
        pageRef: '結論與建議',
        regulationRef: '',
        questionText: '請將改善措施分為短、中、長期三階段，並訂定可追蹤的績效指標。',
        teamHint: '',
        spokenReplyDraft:
          '感謝主席指導。我們會將改善措施分成三個階段，並以每班平均人數、準點率及乘客滿意度作為追蹤指標，納入期末報告修正版。',
        formalResponse: '遵照辦理。將於結論與建議章節增列分期改善措施及績效指標表。',
        revisedPage: '第五章',
        owner: '計畫主持人',
        status: 'pending',
        createdAt: minutesAgo(12 * 60),
      },
    ],
    summary: {
      executiveSummary:
        '（虛構範例）會議檢討假日接駁公車三個月試辦成果，平均每班 14 人，要求調整班次，並將改善措施分期訂定績效指標。',
      keyDecisions: ['改善措施分為短、中、長期三階段。', '以每班人數、準點率與滿意度作為追蹤指標。'],
      policyHighlights: ['班次調整應兼顧營運效率與偏遠地區需求。'],
      actionItems: [
        { id: 'a-201', horizon: '短期', task: '依各時段搭乘人數提出班次調整方案', owner: '營運規劃組', dueDate: '期末定稿前', done: false },
        { id: 'a-202', horizon: '中期', task: '建立績效指標季報', owner: '計畫主持人', dueDate: '下一季', done: false },
      ],
      updatedAt: minutesAgo(12 * 60),
    },
  }

  return [demo1, demo2]
}

const GLOSSARY_SEED_VERSION_KEY = 'meetbrief_glossary_seed_v'
const CURRENT_GLOSSARY_SEED_VERSION = '2'

export async function initializeDatabaseIfEmpty(): Promise<void> {
  const glossaryCount = await db.glossary.count()
  const seededVersion = localStorage.getItem(GLOSSARY_SEED_VERSION_KEY)

  if (glossaryCount === 0) {
    await db.glossary.bulkPut(DEFAULT_GLOSSARY)
    localStorage.setItem(GLOSSARY_SEED_VERSION_KEY, CURRENT_GLOSSARY_SEED_VERSION)
  } else if (seededVersion !== CURRENT_GLOSSARY_SEED_VERSION) {
    const existingIds = new Set((await db.glossary.toArray()).map((g) => g.id))
    const missingDefaults = DEFAULT_GLOSSARY.filter((g) => !existingIds.has(g.id))
    if (missingDefaults.length > 0) {
      await db.glossary.bulkPut(missingDefaults)
    }
    localStorage.setItem(GLOSSARY_SEED_VERSION_KEY, CURRENT_GLOSSARY_SEED_VERSION)
  }

  const stored = await db.glossary.toArray()
  const migrated = stored.map(migrateGlossaryTerm).filter((g, i) => g !== stored[i])
  if (migrated.length > 0) await db.glossary.bulkPut(migrated)

  const meetingCount = await db.meetings.count()
  if (meetingCount === 0) {
    await db.meetings.bulkPut(createDemoMeetings())
  }
}
