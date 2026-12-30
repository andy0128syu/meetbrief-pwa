import Dexie, { type Table } from 'dexie'
import type {
  AISettings,
  AudioSegmentRecord,
  GlossaryTerm,
  Meeting,
  Participant,
  ParticipantPreset,
  ReferenceFileRecord,
} from '../types/meeting'
import { formatLocalDate } from '../utils/format'

class MeetBriefDB extends Dexie {
  meetings!: Table<Meeting, string>
  audioSegments!: Table<AudioSegmentRecord, string>
  glossary!: Table<GlossaryTerm, string>
  referenceFiles!: Table<ReferenceFileRecord, string>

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
  }
}

export const db = new MeetBriefDB()

export const DEFAULT_AI_SETTINGS: AISettings = {
  provider: 'gemini',
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  openaiApiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiModel: 'gpt-4o-mini',
  autoExtractIntervalMin: 0,
  speakerDefaultRole: '審查委員',
  organizationName: '專案顧問團隊',
}

const SETTINGS_STORAGE_KEY = 'meetbrief_ai_settings_v1'
const PRESETS_STORAGE_KEY = 'meetbrief_participant_presets_v1'

const RETIRED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3.5-flash',
])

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
    if (!raw) return { ...DEFAULT_AI_SETTINGS }
    const merged = { ...DEFAULT_AI_SETTINGS, ...JSON.parse(raw) } as AISettings
    if (!merged.geminiModel || RETIRED_GEMINI_MODELS.has(merged.geminiModel)) {
      merged.geminiModel = DEFAULT_AI_SETTINGS.geminiModel
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(merged))
    }
    return merged
  } catch {
    return { ...DEFAULT_AI_SETTINGS }
  }
}

export function saveAISettings(settings: AISettings): void {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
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

  // 交通運輸模型與數據評估（來自 R118 會議）
  { id: 'g-11', term: '現況交通量', aliases: ['現況交量'], category: '交通評估', note: '服務水準等級 A–F' },
  { id: 'g-24', term: 'OD表', aliases: ['歐弟表', '歐迪表', 'OD標', '歐D表'], category: '交通模型', note: '旅次起迄矩陣表 (Origin-Destination)' },
  { id: 'g-25', term: '區心', aliases: ['區星'], contextAliases: ['區新', '去心'], category: '交通模型', note: '交通分析分區中心點 (Centroid)' },
  { id: 'g-26', term: '指派', aliases: ['紙派'], contextAliases: ['只派'], category: '交通模型', note: '路網交通量指派 (Traffic Assignment)' },
  { id: 'g-27', term: '迭代', aliases: ['跌代', '疊帶', '疊代'], category: '交通模型', note: '模型迭代收斂平衡' },
  { id: 'g-28', term: '模型推估', aliases: ['模型推骨'], contextAliases: ['模式推估'], category: '交通模型' },
  { id: 'g-29', term: '自然成長', aliases: [], contextAliases: ['自然成長率'], category: '交通模型', note: '人口與旅次自然成長基準' },
  { id: 'g-30', term: '聯外線', aliases: ['連外線'], category: '交通模型', note: '對外聯外路網／區內線對照' },

  // 道路幾何設計與橋梁工程（來自城鄉局與中和交流道會議）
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

  const demo1: Meeting = {
    id: 'demo-bazhang-review',
    title: '【範例】八掌二橋、嘉68 計畫書審查會議',
    projectCode: '嘉68 / 八掌二橋',
    meetingType: '審查會議',
    location: '審查會議室（實務結構範例）',
    dateStr: today,
    createdAt: now - 3600 * 1000,
    updatedAt: now - 1800 * 1000,
    durationSec: 1289,
    isDemo: true,
    referenceDocs: [
      {
        id: 'ref-1',
        title: '計畫書核心數據備忘（簡報前準備）',
        content:
          '1. 八掌二橋及嘉31/嘉68 生活圈交通系統建設計畫評估表原自評 53 分，團隊已備妥補充區域聯外及防災替代效益論述以爭取達 60 分門檻。\n2. 計畫書第 9 頁交通量調查資料已於 3 天前重新校核，尖峰路段實際服務水準為 D 級，原表誤植為 A 級，將於定稿版同步更正。\n3. 法規引用清單已整理至最新：道路交通標誌標線號誌設置規則（114 年修訂版）、申請跨河構造物審核要點（113 年 1 月版）。',
        addedAt: now - 7200 * 1000,
      },
    ],
    transcript: [
      {
        id: 't-101',
        timestampSec: 303,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '針對嘉31線及八掌二橋的部分，第一點是生活圈交通系統建設計畫裡面的評估表總分才 53 分，分數較低，建議重新檢視評估表，看能不能有其他項目可以再加分。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-102',
        timestampSec: 322,
        speaker: '專案同事（旁白）',
        role: '團隊旁白',
        text: '不能那樣，要加到 60 分才過門檻，但現有欄位已經很難改了。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-103',
        timestampSec: 333,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第二點，在生活圈評估表中，你們「現況交通量」標明是 D（或 B），但計畫書第 9 頁所列現況交通量都是 A，如果都是 A，這 3 分就會變成 0 分，分數還會再更低，這部分請重新核對。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-104',
        timestampSec: 360,
        speaker: '專案同事（旁白）',
        role: '團隊旁白',
        text: '那是上一版的交通量表格，我再重抓一下最新的尖峰分析。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-105',
        timestampSec: 365,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第三點，計畫書目錄與計畫緣起缺第 9 項「配合國土空間發展策略計畫進行區域協商整合」，這項請補上去。第四點，計畫書漏掉第三大項主標題「建設目標與效益說明」，小點都有但大標題缺漏。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-106',
        timestampSec: 400,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第五點，「初步規劃構想」請修正為第四大項「計畫內容」，依照我們固定的章節架構。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-107',
        timestampSec: 418,
        speaker: '審查委員 A',
        role: '審查委員',
        text: '第六點，第 8 頁的「道路交通標誌標線號誌設置規則」已經有 114 年最新版本，請修正引用；另第 18 頁「申請跨河構造物審核要點」也請改成 113 年 1 月版本。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-108',
        timestampSec: 443,
        speaker: '專案同事（旁白）',
        role: '團隊旁白',
        text: '法規那兩個我們前陣子更新過一次，整個都有改了，只是這份印出來的是上一版。',
        source: 'ai-audio',
        isRefined: true,
      },
    ],
    questions: [
      {
        id: 'q-101',
        orderNo: 1,
        timestampSec: 303,
        speaker: '審查委員 A',
        category: '評分修正',
        pageRef: '生活圈評估表',
        regulationRef: '生活圈交通系統建設計畫',
        questionText: '生活圈交通系統建設計畫評估表總分僅 53 分偏低，請重新檢視各評分項目並補充佐證以爭取加分。',
        teamHint: '旁白線索：目標需加至 60 分以上，可由區域聯外與防災替代道路效益補充。',
        spokenReplyDraft:
          '感謝委員提醒。針對評估表目前 53 分部分，團隊會後將逐項重新檢核評分指標，特別針對八掌二橋與嘉31/嘉68 在區域聯外改善、防災救災替代路線及交通安全提升等佐證資料進行補強，力求完整呈現計畫效益並達建議門檻。',
        formalResponse:
          '遵照辦理。已重新檢核生活圈交通系統建設計畫評估表各項指標，並補充區域聯外效益、防災替代功能及交通安全改善量化佐證資料，修正後評估表詳見計畫書附錄。',
        revisedPage: '附錄一、P.12',
        owner: '交通規劃組',
        status: 'pending',
        createdAt: now - 3000 * 1000,
      },
      {
        id: 'q-102',
        orderNo: 2,
        timestampSec: 333,
        speaker: '審查委員 A',
        category: '數據核對',
        pageRef: '計畫書 P.9、評估表',
        regulationRef: '',
        questionText: '評估表所填「現況交通量」等級與計畫書第 9 頁（均列為 A 級）不一致，若為 A 級將導致該項 3 分歸零，請重新查核。',
        teamHint: '旁白線索：計畫書 P.9 為上一版誤植，3 天前已重抓最新尖峰數據（實測為 D 級）。',
        spokenReplyDraft:
          '向委員說明並致歉，計畫書第 9 頁誤植為先前舊版調查表格，團隊日前已重新核對最新尖峰小時交通量調查結果，該路段實際服務水準確實為 D 級，與評估表一致。我們將於修正版立即更新第 9 頁表格與分析說明，確保前後數據完全相符。',
        formalResponse:
          '遵照辦理。經重新核對最新尖峰小時交通量實測資料，確認計畫書第 9 頁原表誤植舊版數據，已同步修正第 9 頁服務水準表為 D 級，並與生活圈評估表數據核對一致。',
        revisedPage: 'P.9、評估表',
        owner: '交通規劃組',
        status: 'pending',
        createdAt: now - 2900 * 1000,
      },
      {
        id: 'q-103',
        orderNo: 3,
        timestampSec: 365,
        speaker: '審查委員 A',
        category: '章節缺漏',
        pageRef: '目錄、計畫緣起',
        regulationRef: '國土空間發展策略計畫',
        questionText: '計畫緣起漏列第 9 項「配合國土空間發展策略計畫進行區域協商整合」，且計畫書缺少第三大項主標題「建設目標與效益說明」。',
        teamHint: '',
        spokenReplyDraft:
          '感謝委員細心指正。計畫緣起將依規定補列第 9 項「配合國土空間發展策略計畫進行區域協商整合」之相關說明；同時也會補齊第三大項「建設目標與效益說明」主標題並重新校正目錄頁碼。',
        formalResponse:
          '遵照辦理。已於計畫緣起增列第 9 項區域協商整合說明，並補齊第三大項「建設目標與效益說明」章節標題與目錄頁碼。',
        revisedPage: '目錄、P.3、P.10',
        owner: '報告彙整組',
        status: 'pending',
        createdAt: now - 2800 * 1000,
      },
      {
        id: 'q-104',
        orderNo: 4,
        timestampSec: 400,
        speaker: '審查委員 A',
        category: '章節缺漏',
        pageRef: '第四大項',
        regulationRef: '',
        questionText: '原章節名稱「初步規劃構想」請依固定格式修正為第四大項「計畫內容」。',
        teamHint: '',
        spokenReplyDraft:
          '是的，我們將依照審查機關標準章節架構，把「初步規劃構想」統一更名為第四大項「計畫內容」，並同步檢查全書各章節命名一致性。',
        formalResponse:
          '遵照辦理。已將「初步規劃構想」修正為第四大項「計畫內容」，並全書同步更新章節標題。',
        revisedPage: '目錄、P.14',
        owner: '報告彙整組',
        status: 'answered',
        createdAt: now - 2700 * 1000,
      },
      {
        id: 'q-105',
        orderNo: 5,
        timestampSec: 418,
        speaker: '審查委員 A',
        category: '法規更新',
        pageRef: '計畫書 P.8、P.18',
        regulationRef: '道路交通標誌標線號誌設置規則(114年)、申請跨河構造物審核要點(113年1月)',
        questionText: '第 8 頁「道路交通標誌標線號誌設置規則」請更新為 114 年版；第 18 頁「申請跨河構造物審核要點」請更新為 113 年 1 月版。',
        teamHint: '旁白線索：團隊最新電子檔其實已經全面更新法規年份，僅現場紙本印到上一版。',
        spokenReplyDraft:
          '向委員報告，這兩項法規最新版本團隊其實已在最新電子檔完成全面校訂，現場提供之紙本因印製時程較早仍為前一版。我們會於定稿版確認第 8 頁已更新為 114 年版設置規則、第 18 頁已更新為 113 年 1 月版審核要點，並再全面檢核全書引用法規年份。',
        formalResponse:
          '遵照辦理。已將第 8 頁修正為 114 年最新修訂之「道路交通標誌標線號誌設置規則」，第 18 頁修正為 113 年 1 月版「申請跨河構造物審核要點」，並完成全書法規年份複檢。',
        revisedPage: 'P.8、P.18',
        owner: '法規品管組',
        status: 'pending',
        createdAt: now - 2600 * 1000,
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
        pageRef: '計畫書 P.9、生活圈評估表',
        evidenceGap: '評估表自評「現況交通量」為 D 級（得 3 分），但計畫書第 9 頁表格全部列為 A 級，兩處數據直接衝突。',
        questionDraft:
          '第一點，請簡報單位說明：生活圈評估表裡「現況交通量」填寫為 D 級，但計畫書第 9 頁所列現況服務水準全部都是 A 級；若實測為 A 級，該項 3 分將歸零且總分會進一步下降，請問哪一份才是最新調查數據？',
        formalComment:
          '生活圈評估表之「現況交通量」評等與計畫書第 9 頁所列數據（A 級）不一致，請重新查核原始交通量調查資料並修正前後表格使其相符。',
        presenterReply: '簡報單位現場說明：P.9 誤植舊版表格，三天前已重抓最新尖峰數據確為 D 級，定稿版將同步更正。',
        status: 'to-ask',
        createdAt: now - 5000 * 1000,
      },
      {
        id: 'ri-102',
        orderNo: 2,
        timestampSec: 0,
        source: 'pre-review',
        category: '法規過舊',
        severity: '中',
        pageRef: '計畫書 P.8、P.18',
        evidenceGap: '第 8 頁引用舊版「道路交通標誌標線號誌設置規則」，第 18 頁「申請跨河構造物審核要點」亦非 113 年 1 月最新版本。',
        questionDraft:
          '第二點，關於法規引用部分：第 8 頁的「道路交通標誌標線號誌設置規則」已經有 114 年最新版本，另外第 18 頁「申請跨河構造物審核要點」也請確認更新為 113 年 1 月版，並檢視相關設計規範是否受新法影響。',
        formalComment:
          '請將計畫書第 8 頁更新為 114 年最新修訂之「道路交通標誌標線號誌設置規則」，第 18 頁更新為 113 年 1 月版「申請跨河構造物審核要點」，並全面複檢全書引用法規年份。',
        presenterReply: '',
        status: 'to-ask',
        createdAt: now - 4800 * 1000,
      },
      {
        id: 'ri-103',
        orderNo: 3,
        timestampSec: 0,
        source: 'pre-review',
        category: '架構缺漏',
        severity: '中',
        pageRef: '目錄、計畫緣起、第三／四大項',
        evidenceGap: '計畫緣起漏列第 9 項「配合國土空間發展策略計畫進行區域協商整合」，且缺第三大項主標題「建設目標與效益說明」。',
        questionDraft:
          '第三點，計畫書架構請依審查格式補正：計畫緣起請補列第 9 項區域協商整合說明，並補齊第三大項「建設目標與效益說明」主標題，同時將「初步規劃構想」正名為第四大項「計畫內容」。',
        formalComment:
          '請依公部門計畫書標準格式補列計畫緣起第 9 項區域協商整合內容、補齊第三大項主標題「建設目標與效益說明」，並將第四大項名稱修正為「計畫內容」。',
        presenterReply: '',
        status: 'to-ask',
        createdAt: now - 4600 * 1000,
      },
    ],
    summary: {
      executiveSummary:
        '本次審查會議針對「八掌二橋及嘉68／嘉31線」生活圈交通系統建設計畫書進行逐項檢視。委員共提出 5 大類修正重點，涵蓋評估表分數偏低（53 分）、計畫書第 9 頁交通量數據與評估表不一致、章節標題與目錄漏列，以及第 8 頁與第 18 頁引用法規年份過舊等問題。團隊內部已確認交通量與法規皆有新版資料可立即更新。',
      keyDecisions: [
        '生活圈評估表須補強聯外與防災佐證，力求總分突破 60 分門檻。',
        '全面核對計畫書第 9 頁現況交通量與評估表服務水準等級（更正為 D 級）。',
        '依公部門標準格式修正章節架構（補列第 9 項緣起、第三大項標題、改第四大項為「計畫內容」）。',
        '同步更新全書法規年份至 113／114 年最新版本後提送定稿。',
      ],
      policyHighlights: [
        '須明確呼應「國土空間發展策略計畫」區域協商整合機制。',
      ],
      actionItems: [
        { id: 'a-1', horizon: '立即辦理', task: '重抓並更新 P.9 尖峰交通量與服務水準表，與評估表核對一致', owner: '交通規劃組', dueDate: '會後 2 日內', done: false },
        { id: 'a-2', horizon: '短期', task: '補充評估表加分項目佐證論述（防災替代、區域聯外效益）', owner: '交通規劃組', dueDate: '會後 5 日內', done: false },
        { id: 'a-3', horizon: '立即辦理', task: '補齊目錄第三大項標題、緣起第 9 項及 P.8/P.18 最新法規年份', owner: '報告彙整組', dueDate: '會後 3 日內', done: true },
      ],
      updatedAt: now - 1800 * 1000,
    },
  }

  const demo2: Meeting = {
    id: 'demo-nlma-policy',
    title: '【範例】國土署期末審查（中央與地方推動方向）',
    projectCode: '國土署期末審查',
    meetingType: '審查會議',
    location: '國土管理署會議室（實務結構範例）',
    dateStr: today,
    createdAt: now - 86400 * 1000,
    updatedAt: now - 43200 * 1000,
    durationSec: 3708,
    isDemo: true,
    referenceDocs: [],
    transcript: [
      {
        id: 't-201',
        timestampSec: 2920,
        speaker: '審查長官',
        role: '主席／長官',
        text: '中央訂定法令規定或政策方向，某種程度上是要協助地方政府執行單位，在面對議員或里長民意反彈時，有一個明確的法令依據跟靠山；推動上仍需兼顧因地制宜與中央地方配合。',
        source: 'ai-audio',
        isRefined: true,
      },
      {
        id: 't-202',
        timestampSec: 2995,
        speaker: '審查長官',
        role: '主席／長官',
        text: '本案建議事項非常多，但希望督工組與總顧這邊能分類出短、中、長期的計畫目標去釐訂；另外總顧的定位是減輕行政單位負擔，初期經費配置也應審慎分期控管，避免執行走樣。',
        source: 'ai-audio',
        isRefined: true,
      },
    ],
    questions: [
      {
        id: 'q-201',
        orderNo: 1,
        timestampSec: 2995,
        speaker: '審查長官',
        category: '政策方向',
        pageRef: '期末報告建議事項章節',
        regulationRef: '中央法令依據與地方執行機制',
        questionText: '計畫所提建議事項繁多，請依「短期、中期、長期」分類釐訂推動目標，並明確說明總顧如何減輕地方行政單位負擔。',
        teamHint: '',
        spokenReplyDraft:
          '感謝長官指導。我們將於期末報告修正版中，將所有建議事項系統化區分為「短期可立即落實」、「中期制度銜接」與「長期滾動檢討」三階段目標表，同時明確界定中央法令作為地方執行依據之角色，以及總顧團隊協助減輕行政負擔的具體作業機制。',
        formalResponse:
          '遵照辦理。已於期末報告結論與建議章節增列「短、中、長期分期推動目標矩陣」，並補充中央／地方權責分工及總顧協助減輕行政負擔之執行作業說明。',
        revisedPage: '第五章 結論與建議',
        owner: '計畫主持人',
        status: 'pending',
        createdAt: now - 43200 * 1000,
      },
    ],
    summary: {
      executiveSummary:
        '會議聚焦中央政策法規如何作為地方政府面對民意反彈之執法靠山，並要求期末報告將龐雜建議事項依短、中、長期階段清楚分級，同時審慎設計總顧問定位與初期經費分期核撥機制。',
      keyDecisions: [
        '期末報告建議事項改以「短期／中期／長期」三階段目標架構重新彙整。',
        '強化中央法令依據對地方執行單位（面對議會與地方反彈）之制度支撐論述。',
        '總顧問機制應以減輕地方行政負擔為核心，並搭配審慎的分期經費控管。',
      ],
      policyHighlights: [
        '中南部及偏鄉地區路段改善仍具高度成長空間，須兼顧因地制宜與資源效益管控。',
      ],
      actionItems: [
        { id: 'a-201', horizon: '短期', task: '盤點短期可立即執行項目並獨立列出優先清單', owner: '總顧團隊', dueDate: '期末定稿前', done: false },
        { id: 'a-202', horizon: '中期', task: '建立中央與地方協作及總顧減輕行政負擔標準流程', owner: '計畫主持人', dueDate: '下階段計畫', done: false },
        { id: 'a-203', horizon: '長期', task: '規劃偏鄉型地區路段改善效益追蹤與分期補助指標', owner: '政策研究組', dueDate: '中長期計畫', done: false },
      ],
      updatedAt: now - 43200 * 1000,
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
