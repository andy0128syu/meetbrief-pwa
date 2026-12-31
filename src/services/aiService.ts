import type {
  AISettings,
  ActionItem,
  AudioSegmentRecord,
  CaseFollowUp,
  FollowUpResult,
  CommitteeQuestion,
  GlossaryTerm,
  Meeting,
  MeetingSummary,
  Participant,
  QuestionCategory,
  ReferenceDoc,
  ReferenceFileRecord,
  ReviewSeverity,
  ReviewerCategory,
  ReviewerInquiry,
  SpeakerRole,
  TranscriptEntry,
} from '../types/meeting'
import { db } from '../db/database'
import {
  AIServiceError,
  DEFAULT_GEMINI_MODEL,
  type GeminiRequestOptions,
  combineSignals,
  createUserAbortError,
  isAbortError,
  postGeminiGenerateContent,
  sleepAbortable,
} from './geminiClient'
import { isOfficialOpenAI, transcribeWithOpenAI } from './openaiTranscription'
import { extractClips, splitAudio } from '../utils/audioSplit'
import type { CaseItem } from '../utils/cases'
import { type SpeakerMerge } from '../utils/speakers'
import { parseModelJson } from '../utils/json'
import { selectReferenceText } from '../utils/referenceSelect'
import { applyGlossaryCorrections, formatTimecode, generateId, resolveAudioMimeType } from '../utils/format'

export interface AudioProgressCallback {
  (stage: string, percent: number): void
}

function buildParticipantsPrompt(
  participants?: Participant[],
  expectedCount?: number
): string {
  const list = participants || []
  if (!list.length && !expectedCount) return ''
  const countLine = expectedCount
    ? `本場會議預計出席人數：約 ${expectedCount} 人（請勿無故將同一人聲拆成過多不同語者）。`
    : ''
  const rows = list.map((p, idx) => {
    const hint = p.voiceHint?.trim() ? `｜聲音或職責特徵：${p.voiceHint.trim()}` : ''
    return `${idx + 1}. ${p.name}（角色：${p.role}${hint}）`
  })
  return `\n【本場與會人員名單與人聲分辨指引】\n${countLine}\n${rows.join('\n')}\n語者辨識規則：\n- 請結合不同人的音色、男女聲、語氣、離麥克風遠近以及主持人點名線索（如「請陳委員發言」），盡量將 speaker 精準對應至上述名單中的真實姓名與 role。\n- 若出現名單之外的新聲音，請以「審查委員 1」「未列名與會者 1」等一致編號標記，方便會後批次更名。\n`
}

function buildGlossaryPrompt(glossary: GlossaryTerm[]): string {
  if (!glossary.length) return ''
  const lines = glossary.map((g) => {
    const aliasText = g.aliases.length ? `（常見誤辨：${g.aliases.join('、')}）` : ''
    const contextText = g.contextAliases?.length
      ? `（以下說法請依上下文判斷，語意通順時勿更動：${g.contextAliases.join('、')}）`
      : ''
    const noteText = g.note ? ` — ${g.note}` : ''
    return `- ${g.term}${aliasText}${contextText}${noteText}`
  })
  return `\n【本專案專業術語詞庫（請務必優先採用正確專有名詞）】\n${lines.join('\n')}\n`
}

const REFERENCE_CHARS = 30_000
const LIVE_REFERENCE_CHARS = 10_000

function buildReferencePrompt(refs: ReferenceDoc[], query: string, budget = REFERENCE_CHARS): string {
  if (!refs.length) return ''
  const { text, partial } = selectReferenceText(refs, query, budget)
  if (!text) return ''
  const note = partial ? '（資料較長，以下只列出與本次內容最相關的段落；未列出不代表原文沒有）\n' : ''
  return `\n【事前上傳之簡報／計畫書參考資料】\n${note}${text}\n引用上述資料時請註明檔名與頁碼（例如：報告書 P.9）。資料中查不到的數據或頁碼不可自行編造，請寫「會後確認後補充」。\n`
}

// Long enough for a full-day meeting with OpenAI and Gemini; self-hosted models usually take far less
const TRANSCRIPT_CHARS = 200_000
const SELF_HOSTED_TRANSCRIPT_CHARS = 20_000

/** The whole transcript, or notes on every part of it when the model could not take it in one go. */
async function fitTranscript(settings: AISettings, lines: string[], signal?: AbortSignal): Promise<string> {
  const selfHosted = settings.provider !== 'gemini' && !isOfficialOpenAI(settings.openaiBaseUrl || 'https://api.openai.com/v1')
  const limit = selfHosted ? SELF_HOSTED_TRANSCRIPT_CHARS : TRANSCRIPT_CHARS
  const full = lines.join('\n')
  if (full.length <= limit) return full

  const parts: string[] = ['']
  for (const line of lines) {
    if (parts[parts.length - 1].length + line.length > limit * 0.8) parts.push('')
    parts[parts.length - 1] += `${line}\n`
  }
  const notes: string[] = []
  for (const [i, part] of parts.entries()) {
    if (signal?.aborted) throw createUserAbortError()
    const raw = await callLLMText(
      settings,
      `以下是會議逐字稿的第 ${i + 1}／${parts.length} 部分。請依時間順序整理成重點，保留時間、發言人、數字、頁碼、法規名稱、決議與承諾事項，不要加入原文沒有的內容。請嚴格回傳 JSON：{"notes":"每行一項重點，行首保留時間"}\n\n${part}`,
      true,
      signal
    )
    const { notes: text } = safeParseJson<{ notes?: string }>(raw)
    if (!text) throw new Error(`第 ${i + 1} 部分逐字稿整理失敗，請再試一次`)
    notes.push(text)
  }
  return `（逐字稿較長，以下為各部分的重點整理）\n${notes.join('\n')}`
}

function safeParseJson<T>(raw: string): T {
  return parseModelJson<T>(raw).value
}

export function hasConfiguredAIKey(settings: AISettings): boolean {
  if (settings.provider === 'gemini') return Boolean(settings.geminiApiKey.trim())
  return Boolean(settings.openaiApiKey.trim() || settings.openaiBaseUrl.includes('localhost'))
}

const DEFAULT_OPENAI_MODEL = 'gpt-6-luna'
const OPENAI_TEXT_TIMEOUT_MS = 180_000

export async function fetchAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const trimmed = apiKey.trim()
  if (!trimmed) throw new Error('請先填入 Gemini API Key')
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
    headers: { 'x-goog-api-key': trimmed },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const errText = await res.text()
    throw new Error(`無法取得模型清單 (${res.status})：${errText.slice(0, 180)}`)
  }
  const data = (await res.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>
  }
  return (data.models || [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .map((m) => (m.name || '').replace(/^models\//, ''))
    .filter((id) => id.startsWith('gemini-') && !id.includes('tts') && !id.includes('embedding'))
}

async function callGeminiText(
  settings: AISettings,
  prompt: string,
  jsonMode = true,
  signal?: AbortSignal,
  responseSchema?: Record<string, unknown>
): Promise<string> {
  const apiKey = settings.geminiApiKey.trim()
  if (!apiKey) throw new Error('尚未設定 Gemini API Key，請先至「設定與詞庫」填入。')
  const model = settings.geminiModel || DEFAULT_GEMINI_MODEL

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      ...(jsonMode && responseSchema ? { responseSchema } : {}),
    },
  }

  const res = await postGeminiGenerateContent(apiKey, model, body, 'Gemini API 呼叫失敗', { signal })

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  if (!text) throw new Error('Gemini API 未回傳任何文字內容。')
  return text
}

async function callOpenAICompatibleText(
  settings: AISettings,
  prompt: string,
  jsonMode = true,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw createUserAbortError()
  const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
  const apiKey = settings.openaiApiKey.trim()
  const model = settings.openaiModel || DEFAULT_OPENAI_MODEL

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  const body = {
    model,
    messages: [
      {
        role: 'system',
        content: '你是台灣資深工程顧問與公部門審查會議秘書，精通繁體中文（台灣用語）與審查意見回覆。',
      },
      { role: 'user', content: prompt },
    ],
  }
  // Current OpenAI models reject a custom temperature while reasoning
  const tuning = {
    ...(isOfficialOpenAI(baseUrl) ? {} : { temperature: 0.2 }),
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  }
  const send = async (payload: Record<string, unknown>) => {
    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: combineSignals(OPENAI_TEXT_TIMEOUT_MS, signal),
      })
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw createUserAbortError()
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        throw new Error('OpenAI 相容 API 回應逾時，請稍後重試。')
      }
      throw err
    }
  }

  let res = await send({ ...body, ...tuning })
  // Optional parameters differ between models; the prompt alone already asks for JSON
  if (res.status === 400) res = await send(body)
  // Retry once on transient rate limit / overload
  if (res.status === 429 || res.status === 503) {
    await sleepAbortable(4_000, signal)
    res = await send({ ...body, ...tuning })
  }

  if (!res.ok) {
    const errText = await res.text()
    throw new Error(`OpenAI 相容 API 呼叫失敗 (${res.status})：${errText.slice(0, 260)}`)
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>
  }
  const text = data.choices?.[0]?.message?.content ?? ''
  if (!text) throw new Error('模型未回傳文字內容。')
  return text
}

async function callLLMText(
  settings: AISettings,
  prompt: string,
  jsonMode = true,
  signal?: AbortSignal,
  responseSchema?: Record<string, unknown>
): Promise<string> {
  if (settings.provider === 'gemini') {
    return callGeminiText(settings, prompt, jsonMode, signal, responseSchema)
  }
  return callOpenAICompatibleText(settings, prompt, jsonMode, signal)
}

export async function testAIConnection(settings: AISettings): Promise<string> {
  const reply = await callLLMText(
    settings,
    '請僅回覆 JSON：{"status":"ok","message":"連線成功，繁體中文審查秘書已就緒"}',
    true
  )
  const parsed = safeParseJson<{ message?: string }>(reply)
  return parsed.message || '連線成功！'
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = String(reader.result || '')
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = () => reject(new Error('無法讀取音訊檔案內容'))
    reader.readAsDataURL(blob)
  })
}

// Gemini resumable upload chunk granularity (8 MB, must be multiple of 8 MB except final chunk)
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024

async function uploadToGeminiFilesAPI(
  apiKey: string,
  file: Blob,
  mimeType: string,
  displayName: string,
  onProgress?: AudioProgressCallback,
  signal?: AbortSignal
): Promise<{ uri: string; name: string }> {
  if (signal?.aborted) throw createUserAbortError()
  onProgress?.('建立大型檔案上傳通道（支援最高 2GB）...', 15)
  const startRes = await fetch(
    'https://generativelanguage.googleapis.com/upload/v1beta/files',
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(file.size),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
      signal: combineSignals(60_000, signal),
    }
  )

  if (!startRes.ok) {
    const errText = await startRes.text()
    throw new Error(`初始化 Gemini Files 上傳失敗 (${startRes.status})：${errText.slice(0, 200)}`)
  }

  const uploadUrl = startRes.headers.get('X-Goog-Upload-URL')
  if (!uploadUrl) {
    throw new Error('Gemini API 未回傳上傳網址（請檢查網路或 API Key 權限）')
  }

  // Upload in 8 MB chunks so users get real progress feedback and fast cancellation
  let offset = 0
  let finalRes: Response | null = null
  const totalBytes = Math.max(1, file.size)

  while (offset < file.size || (file.size === 0 && !finalRes)) {
    if (signal?.aborted) throw createUserAbortError()
    const end = Math.min(file.size, offset + UPLOAD_CHUNK_BYTES)
    const isLast = end >= file.size
    const chunk = file.size > UPLOAD_CHUNK_BYTES ? file.slice(offset, end) : file
    const pct = 18 + Math.round((offset / totalBytes) * 30)
    onProgress?.(
      file.size > UPLOAD_CHUNK_BYTES
        ? `上傳檔案至 Gemini（${Math.round((offset / totalBytes) * 100)}%）...`
        : '正在上傳完整檔案至 Gemini 進行長時數分析...',
      pct
    )

    const res = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Offset': String(offset),
        'X-Goog-Upload-Command': isLast ? 'upload, finalize' : 'upload',
        'Content-Type': mimeType,
      },
      body: chunk,
      signal: combineSignals(180_000, signal),
    })

    if (!res.ok) {
      const errText = await res.text()
      throw new Error(`上傳檔案失敗 (${res.status})：${errText.slice(0, 200)}`)
    }
    offset = end
    if (isLast) {
      finalRes = res
      break
    }
  }

  if (!finalRes) throw new Error('上傳未完成')

  const uploadJson = (await finalRes.json()) as {
    file?: { uri?: string; name?: string; state?: string }
  }
  const fileUri = uploadJson.file?.uri
  const fileName = uploadJson.file?.name
  if (!fileUri || !fileName) {
    throw new Error('上傳完成但未取得檔案 URI')
  }

  // Wait until file becomes ACTIVE
  let state = uploadJson.file?.state || 'PROCESSING'
  let attempts = 0
  while (state === 'PROCESSING' && attempts < 150) {
    if (signal?.aborted) throw createUserAbortError()
    onProgress?.('雲端 AI 正在解碼檔案...', Math.min(62, 48 + attempts))
    await sleepAbortable(2000, signal)
    const statusRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}`,
      { headers: { 'x-goog-api-key': apiKey }, signal: combineSignals(30_000, signal) }
    )
    if (statusRes.ok) {
      const statusData = (await statusRes.json()) as { state?: string }
      state = statusData.state || 'ACTIVE'
    }
    attempts += 1
  }

  if (state === 'FAILED') {
    throw new Error('檔案雲端解碼失敗，請確認檔案未損毀或轉存為 m4a / mp3 / wav / pdf 後再試。')
  }

  if (state === 'PROCESSING') {
    throw new Error('雲端解碼檔案逾時，請稍後再試。')
  }

  return { uri: fileUri, name: fileName }
}

interface RawTranscriptEntry {
  timestampSec: number
  speaker: string
  role: SpeakerRole
  text: string
}

type RawDecision = string | { text?: string; sourceQuote?: string }

function splitDecisions(raw: RawDecision[] = []): Pick<MeetingSummary, 'keyDecisions' | 'decisionQuotes'> {
  const decisions = raw
    .map((d) => (typeof d === 'string' ? { text: d, quote: '' } : { text: d?.text ?? '', quote: d?.sourceQuote ?? '' }))
    .filter((d) => d.text.trim())
  return {
    keyDecisions: decisions.map((d) => d.text),
    decisionQuotes: Object.fromEntries(decisions.map((d) => [d.text, d.quote])),
  }
}

interface AudioAnalysisPayload {
  questions?: Array<{
    timestampSec: number
    speaker: string
    category: QuestionCategory
    pageRef: string
    regulationRef: string
    questionText: string
    sourceQuote?: string
    teamHint: string
    spokenReplyDraft: string
    formalResponse: string
  }>
  executiveSummary?: string
  keyDecisions?: RawDecision[]
  policyHighlights?: string[]
  actionItems?: Array<{
    horizon: '短期' | '中期' | '長期' | '立即辦理'
    task: string
    owner: string
    dueDate: string
  }>
}

function normalizeRole(role?: string): SpeakerRole {
  const valid: SpeakerRole[] = ['審查委員', '主席／長官', '業務單位', '我方團隊', '團隊旁白', '未指定']
  if (role && valid.includes(role as SpeakerRole)) return role as SpeakerRole
  return '審查委員'
}

function normalizeCategory(cat?: string): QuestionCategory {
  const valid: QuestionCategory[] = [
    '數據核對',
    '法規更新',
    '章節缺漏',
    '評分修正',
    '經費期程',
    '政策方向',
    '現場協調',
    '一般意見',
  ]
  if (cat && valid.includes(cat as QuestionCategory)) return cat as QuestionCategory
  return '一般意見'
}

const MAX_TRANSCRIPT_PASSES = 20
const PIECE_SEC = 5 * 60
// Decoding takes about 230 MB of memory per hour, too much for a tablet beyond ~2 hours
const MAX_SPLIT_BYTES = 60 * 1024 * 1024
/** Pieces already transcribed, so trying the same file again only sends what failed. */
const finishedPieces = new WeakMap<Blob, Set<number>>()
const unfinishedSegmentIds = new Set<string>()

const REFINE_BATCH_CHARS = 6000

async function loadFinishedPieces(file: Blob, segmentId?: string): Promise<Set<number>> {
  const mem = finishedPieces.get(file)
  if (mem) return new Set(mem)
  if (segmentId) {
    try {
      const rec = await db.transcriptionProgress.get(segmentId)
      if (rec?.finishedPieces?.length) {
        unfinishedSegmentIds.add(segmentId)
        return new Set(rec.finishedPieces)
      }
    } catch {
      // IndexedDB may be unavailable in unit tests
    }
  }
  return new Set<number>()
}

async function saveFinishedPieces(file: Blob, finished: Set<number>, segmentId?: string): Promise<void> {
  if (finished.size) {
    finishedPieces.set(file, finished)
    if (segmentId) {
      unfinishedSegmentIds.add(segmentId)
      await db.transcriptionProgress
        .put({ segmentId, finishedPieces: [...finished], updatedAt: Date.now() })
        .catch(() => {})
    }
  }
}

async function clearFinishedPieces(file: Blob, segmentId?: string): Promise<void> {
  finishedPieces.delete(file)
  if (segmentId) {
    unfinishedSegmentIds.delete(segmentId)
    await db.transcriptionProgress.delete(segmentId).catch(() => {})
  }
}

export async function hydrateUnfinishedSegmentIds(): Promise<Set<string>> {
  try {
    const rows = await db.transcriptionProgress.toArray()
    unfinishedSegmentIds.clear()
    for (const r of rows) if (r.finishedPieces.length) unfinishedSegmentIds.add(r.segmentId)
  } catch {
    // ignore
  }
  return new Set(unfinishedSegmentIds)
}

/** True when the next run only fills in the pieces that failed. */
export function hasUnfinishedPieces(file: Blob, segmentId?: string): boolean {
  return finishedPieces.has(file) || Boolean(segmentId && unfinishedSegmentIds.has(segmentId))
}

async function transcribeInPasses(
  requestPass: (resumeFromSec: number | null) => Promise<string>,
  onPass?: (reachedSec: number) => void,
  signal?: AbortSignal
): Promise<{ entries: RawTranscriptEntry[]; incomplete: boolean }> {
  const entries: RawTranscriptEntry[] = []
  let resumeFrom: number | null = null

  for (let pass = 0; pass < MAX_TRANSCRIPT_PASSES; pass += 1) {
    if (signal?.aborted) throw createUserAbortError()
    let batch: RawTranscriptEntry[]
    let truncated: boolean
    try {
      const parsed = parseModelJson<{ transcript?: RawTranscriptEntry[] }>(await requestPass(resumeFrom))
      batch = (parsed.value.transcript || []).filter((t) => t?.text)
      truncated = parsed.truncated
    } catch (err) {
      if (isAbortError(err)) throw err
      if (!entries.length) throw err
      return { entries, incomplete: true }
    }

    const from: number = resumeFrom ?? -1
    const seen = new Set(entries.filter((t) => t.timestampSec === from).map((t) => t.text))
    const fresh = batch.filter((t) => {
      const sec = Number(t.timestampSec) || 0
      return sec > from || (sec === from && !seen.has(t.text))
    })
    entries.push(...fresh)
    if (!truncated) return { entries, incomplete: false }
    if (!fresh.length) return { entries, incomplete: true }

    resumeFrom = fresh.reduce((max, t) => Math.max(max, Number(t.timestampSec) || 0), 0)
    onPass?.(resumeFrom)
  }
  return { entries, incomplete: true }
}

/** Google lists audio/m4a, not audio/mp4, among the supported audio types. */
function geminiAudioMimeType(mimeType: string): string {
  return mimeType === 'audio/mp4' ? 'audio/m4a' : mimeType
}

export interface SpeakerMark {
  sec: number
  name: string
  role: SpeakerRole
}

/** Transcribes ~45 s of the running meeting from the audio itself, plus any new questions in it. Supports both Gemini and OpenAI-compatible / self-hosted servers. */
export async function transcribeLiveWindow(params: {
  audio: Blob
  startSec: number
  endSec: number
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
  speakerMarks: SpeakerMark[]
}): Promise<{ entries: TranscriptEntry[]; questions: CommitteeQuestion[] }> {
  const { audio, startSec, endSec, meeting, settings, glossary, speakerMarks } = params
  const wantQuestions = meeting.roleMode !== 'reviewer'

  const before = meeting.transcript
    .filter((t) => t.timestampSec < startSec && (t.isRefined || t.source === 'manual'))
    .slice(-10)
    .map((t) => `${t.speaker}(${t.role}): ${t.text}`)
    .join('\n')
  const notes = meeting.transcript
    .filter((t) => t.source === 'manual' && t.timestampSec >= startSec && t.timestampSec <= endSec)
    .map((t) => `[${Math.round(t.timestampSec - startSec)}] ${t.text}`)
    .join('\n')
  const marks = speakerMarks
    .map((m) => `[${Math.max(0, Math.round(m.sec - startSec))}] ${m.name}（${m.role}）`)
    .join('\n')
  const known = meeting.questions.map((q) => `- ${q.questionText}`).join('\n')

  const questionRule = wantQuestions
    ? `2. 若這段錄音出現新的委員／長官提問、要求或審查意見，逐條放入 newQuestions，並立即寫出可現場朗讀的 spokenReplyDraft。一般討論、閒聊與重複內容不要列入，沒有就回傳空陣列。沒有依據的數據不要自行編造，改寫為「會後確認後補充」。
【已追蹤的提問（請勿重複）】
${known || '（尚無）'}${buildReferencePrompt(meeting.referenceDocs, `${before}\n${notes}`, LIVE_REFERENCE_CHARS)}`
    : ''
  const questionFormat = wantQuestions
    ? `,
  "newQuestions": [
    { "timestampSec": 0, "speaker": "發言人", "category": "數據核對|法規更新|章節缺漏|評分修正|經費期程|政策方向|現場協調|一般意見", "pageRef": "", "regulationRef": "", "questionText": "具體意見或提問", "sourceQuote": "上面 transcript 中的原話，一字不改抄錄 10～40 字", "teamHint": "", "spokenReplyDraft": "2-4 句口頭回覆", "formalResponse": "以『遵照辦理。』或『敬悉。』開頭" }
  ]`
    : ''

  const clamp = (sec: unknown) => Math.min(Math.max(0, Number(sec) || 0), endSec - startSec)

  if (settings.provider !== 'gemini') {
    const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
    const apiKey = settings.openaiApiKey.trim()
    if (!apiKey && !baseUrl.includes('localhost')) {
      throw new Error('尚未設定 OpenAI 相容 API Key')
    }
    const speech = await transcribeWithOpenAI({
      baseUrl,
      apiKey,
      file: audio,
      fileName: 'live-window.wav',
      meetingTitle: meeting.title,
      glossary,
    })
    if (!speech.lines.length) return { entries: [], questions: [] }
    const rawLines = speech.lines.map((l) => `[${Math.round(clamp(l.timestampSec))}] ${l.text}`).join('\n')
    const refinePrompt = `你是台灣公部門與工程顧問會議的即時聽打員。以下是進行中會議「${meeting.title}」剛辨識出的一小段語音文字。
1. 請修正錯字與標點（繁體中文台灣用語），依發言人分段；timestampSec 以這段開頭為 0。
${questionRule}
${buildParticipantsPrompt(meeting.participants, meeting.expectedParticipantCount)}${buildGlossaryPrompt(glossary)}
【操作者點選的發言人（秒數，僅供參考）】
${marks || '（無）'}
【操作者同時輸入的筆記】
${notes || '（無）'}
【前文（僅供銜接，請勿重複輸出）】
${before || '（無）'}
【本段語音辨識文字】
${rawLines}

請嚴格回傳 JSON：
{
  "transcript": [
    { "timestampSec": 0, "speaker": "發言人", "role": "審查委員|主席／長官|業務單位|我方團隊|團隊旁白|未指定", "text": "逐字內容" }
  ]${questionFormat}
}`
    try {
      const raw = await callOpenAICompatibleText(settings, refinePrompt, true)
      const { value } = parseModelJson<{
        transcript?: RawTranscriptEntry[]
        newQuestions?: AudioAnalysisPayload['questions']
      }>(raw)
      const lines = (value.transcript || [])
        .filter((t) => t?.text?.trim())
        .map((t) => ({ ...t, timestampSec: clamp(t.timestampSec) }))
      const { questions } = mapAnalysisToRecords(
        {
          questions: wantQuestions
            ? (value.newQuestions || [])
                .filter((q) => q?.questionText?.trim())
                .map((q) => ({ ...q, timestampSec: startSec + clamp(q.timestampSec) }))
            : [],
        },
        glossary
      )
      return {
        entries: toTranscriptEntries(
          lines.length
            ? lines
            : speech.lines.map((l) => ({
                timestampSec: clamp(l.timestampSec),
                speaker: speakerMarks[0]?.name || '發言人',
                role: speakerMarks[0]?.role || '未指定',
                text: l.text,
              })),
          startSec,
          glossary,
          lines.length > 0
        ),
        questions,
      }
    } catch {
      const fallbackEntries = speech.lines.map((l) => ({
        timestampSec: clamp(l.timestampSec),
        speaker: speakerMarks[0]?.name || '發言人',
        role: speakerMarks[0]?.role || '未指定',
        text: l.text,
      }))
      return { entries: toTranscriptEntries(fallbackEntries, startSec, glossary, false), questions: [] }
    }
  }

  const apiKey = settings.geminiApiKey.trim()
  if (!apiKey) throw new Error('尚未設定 Gemini API Key')

  const prompt = `你是台灣公部門與工程顧問會議的即時聽打員。附檔是進行中會議「${meeting.title}」的一小段錄音，收音可能較遠或較小聲。
1. 只根據聲音逐字轉譯為繁體中文（台灣用語），加上標點，依發言人換段。聽不清楚的地方寫「（聽不清楚）」，不可猜測或補寫；沒有人說話就回傳空陣列。
${questionRule}
timestampSec 以這段錄音的開頭為 0 計算。
${buildParticipantsPrompt(meeting.participants, meeting.expectedParticipantCount)}${buildGlossaryPrompt(glossary)}
【操作者點選的發言人（秒數，僅供參考，可能延遲）】
${marks || '（無）'}
【操作者同時輸入的筆記】
${notes || '（無）'}
【前文（僅供銜接，請勿重複輸出）】
${before || '（無）'}

請嚴格回傳 JSON：
{
  "transcript": [
    { "timestampSec": 0, "speaker": "發言人", "role": "審查委員|主席／長官|業務單位|我方團隊|團隊旁白|未指定", "text": "逐字內容" }
  ]${questionFormat}
}`

  const res = await postGeminiGenerateContent(
    apiKey,
    settings.geminiModel || DEFAULT_GEMINI_MODEL,
    {
      contents: [
        {
          role: 'user',
          parts: [{ inlineData: { mimeType: 'audio/wav', data: await blobToBase64(audio) } }, { text: prompt }],
        },
      ],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json', maxOutputTokens: 8192 },
    },
    '即時轉譯',
    // The live queue does its own waiting; a stuck request must not block the following audio
    { rounds: 1, timeoutMs: 45_000 }
  )
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  const { value } = parseModelJson<{
    transcript?: RawTranscriptEntry[]
    newQuestions?: AudioAnalysisPayload['questions']
  }>(raw)

  const lines = (value.transcript || [])
    .filter((t) => t?.text?.trim())
    .map((t) => ({ ...t, timestampSec: clamp(t.timestampSec) }))
  const { questions } = mapAnalysisToRecords(
    {
      questions: wantQuestions
        ? (value.newQuestions || [])
            .filter((q) => q?.questionText?.trim())
            .map((q) => ({ ...q, timestampSec: startSec + clamp(q.timestampSec) }))
        : [],
    },
    glossary
  )
  return { entries: toTranscriptEntries(lines, startSec, glossary, true), questions }
}

function toTranscriptEntries(
  raw: RawTranscriptEntry[],
  offsetSec: number,
  glossary: GlossaryTerm[],
  isRefined: boolean
): TranscriptEntry[] {
  return raw.map((t) => ({
    id: generateId('tr'),
    timestampSec: Math.max(0, Math.round((Number(t.timestampSec) || 0) + offsetSec)),
    speaker: t.speaker || '發言人',
    role: normalizeRole(t.role),
    text: applyGlossaryCorrections(t.text || '', glossary),
    source: 'ai-audio',
    isRefined,
  }))
}

export async function transcribeAndAnalyzeAudioFile(params: {
  file: Blob
  fileName: string
  segmentId?: string
  offsetSec?: number
  settings: AISettings
  glossary: GlossaryTerm[]
  referenceDocs: ReferenceDoc[]
  meetingTitle: string
  participants?: Participant[]
  expectedParticipantCount?: number
  existingQuestions?: CommitteeQuestion[]
  onProgress?: AudioProgressCallback
  signal?: AbortSignal
  /** Called as soon as the transcript exists, so it survives a failure in the later analysis. */
  onTranscript: (entries: TranscriptEntry[], covered: Array<{ startSec: number; endSec: number }>) => void
}): Promise<{
  questions: CommitteeQuestion[]
  summaryPatch: Partial<MeetingSummary>
  warnings: string[]
}> {
  const { file, fileName, segmentId, offsetSec = 0, settings, glossary, referenceDocs, meetingTitle, onProgress, signal } = params
  if (signal?.aborted) throw createUserAbortError()
  const mimeType = geminiAudioMimeType(resolveAudioMimeType(file, fileName))
  const context = `${buildParticipantsPrompt(params.participants, params.expectedParticipantCount)}${buildGlossaryPrompt(glossary)}`
  const warnings: string[] = []

  const transcriptRules = `請將「正式委員／長官發言」與「麥克風旁我方團隊低聲討論的旁白」明確區分（旁白的 role 標記為「團隊旁白」）。
${context}
請嚴格回傳以下 JSON 格式（不要包含任何多餘說明文字）：
{
  "transcript": [
    { "timestampSec": 0, "speaker": "審查委員 A", "role": "審查委員|主席／長官|業務單位|我方團隊|團隊旁白|未指定", "text": "逐字稿內容..." }
  ]
}`

  let transcript: TranscriptEntry[]
  let covered: Array<{ startSec: number; endSec: number }> | null = null

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim()
    if (!apiKey) throw new Error('尚未設定 Gemini API Key，請先至「設定與詞庫」填入。')
    const model = settings.geminiModel || DEFAULT_GEMINI_MODEL

    const requestOptions: GeminiRequestOptions = {
      rounds: 5,
      onWait: (sec) => onProgress?.(`AI 伺服器忙碌，${sec} 秒後自動重試...`, 60),
      signal,
    }
    const transcribeAudio = (
      audioPart: Record<string, unknown>,
      previous: RawTranscriptEntry[],
      onPass?: (reachedSec: number) => void
    ) =>
      transcribeInPasses(
        async (resumeFrom) => {
          const resumeRule =
            resumeFrom === null
              ? '請從頭到尾完整轉譯，不要省略或摘要。沒有人說話就回傳空陣列。'
              : `前段已完成。請只轉譯音檔第 ${resumeFrom} 秒（${formatTimecode(resumeFrom)}）之後的內容直到結尾，timestampSec 仍以整個音檔開頭為 0 計算。`
          const continuity = previous.length
            ? `\n【前一段的結尾（僅供銜接與沿用相同的發言人名稱，請勿重複輸出）】\n已出現的發言人：${[...new Set(previous.map((t) => `${t.speaker}(${t.role})`))].join('、')}\n${previous
                .slice(-8)
                .map((t) => `${t.speaker}: ${t.text}`)
                .join('\n')}\n`
            : ''
          const res = await postGeminiGenerateContent(
            apiKey,
            model,
            {
              contents: [
                {
                  role: 'user',
                  parts: [
                    audioPart,
                    {
                      text: `你是台灣資深公共工程／交通／城鄉規劃顧問的審查會議秘書。請聆聽會議錄音（會議名稱：「${meetingTitle}」），辨識不同人聲並輸出逐字稿（繁體中文台灣用語）。\n${resumeRule}\n${continuity}${transcriptRules}`,
                    },
                  ],
                },
              ],
              generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
            },
            '音訊轉譯',
            requestOptions
          )
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
          }
          return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
        },
        onPass,
        signal
      )

    onProgress?.('準備音檔...', 10)
    const pieces = file.size <= MAX_SPLIT_BYTES ? await splitAudio(file, PIECE_SEC) : null

    if (pieces && pieces.length > 1) {
      // Short requests are far less likely to be refused, and one failure costs minutes instead of the meeting
      const finished = await loadFinishedPieces(file, segmentId)
      const entries: RawTranscriptEntry[] = []
      const missing: string[] = []
      covered = []
      let failuresInRow = 0
      let lastError: unknown

      for (const [i, piece] of pieces.entries()) {
        if (signal?.aborted) {
          await saveFinishedPieces(file, finished, segmentId)
          if (entries.length) {
            params.onTranscript(toTranscriptEntries(entries, offsetSec, glossary, true), covered)
          }
          throw createUserAbortError()
        }
        if (finished.has(i)) continue
        const range = `${formatTimecode(piece.startSec)}–${formatTimecode(piece.endSec)}`
        // The service is down for good; waiting through every remaining piece would not help
        if (failuresInRow >= 2) {
          missing.push(range)
          continue
        }
        onProgress?.(`AI 轉譯中：第 ${i + 1}／${pieces.length} 段（${range}）`, 12 + Math.round((i / pieces.length) * 65))
        try {
          const part = { inlineData: { mimeType: 'audio/wav', data: await blobToBase64(piece.blob) } }
          const result = await transcribeAudio(part, entries).catch((err) => {
            if (isAbortError(err) || err instanceof AIServiceError) throw err
            // An unreadable reply is usually fine the second time
            return transcribeAudio(part, entries)
          })
          const length = piece.endSec - piece.startSec
          const lines = result.entries.map((t) => ({
            ...t,
            timestampSec: piece.startSec + Math.min(Math.max(0, Number(t.timestampSec) || 0), length),
          }))
          failuresInRow = 0
          if (result.incomplete) {
            // Not kept, so that trying again transcribes this piece as a whole
            missing.push(range)
            continue
          }
          entries.push(...lines)
          covered.push({ startSec: offsetSec + piece.startSec, endSec: offsetSec + piece.endSec })
          finished.add(i)
          await saveFinishedPieces(file, finished, segmentId)
        } catch (err) {
          if (isAbortError(err)) {
            await saveFinishedPieces(file, finished, segmentId)
            if (entries.length) {
              params.onTranscript(toTranscriptEntries(entries, offsetSec, glossary, true), covered)
            }
            throw err
          }
          if (err instanceof AIServiceError) failuresInRow += 1
          lastError = err
          missing.push(range)
        }
      }

      if (missing.length) {
        await saveFinishedPieces(file, finished, segmentId)
        if (!covered.length) {
          const reason = lastError instanceof Error ? lastError.message : 'AI 回覆不完整'
          throw new Error(`${reason}。已自動重試並換過其他模型，請幾分鐘後再按一次。`)
        }
        warnings.push(
          `有 ${missing.length} 段尚未轉譯：${missing.join('、')}。其餘已保留並記錄進度；再按一次「AI 完整轉譯」只會補這幾段（即使重新整理頁面也支援續傳）。`
        )
      } else {
        await clearFinishedPieces(file, segmentId)
      }
      transcript = toTranscriptEntries(entries, offsetSec, glossary, true)
    } else {
      let audioPart: Record<string, unknown>
      let uploadedFileName: string | null = null

      // Use inline base64 for <= 12 MB, resumable Gemini Files API for larger recordings
      if (file.size <= 12 * 1024 * 1024) {
        onProgress?.('編碼音訊檔案...', 25)
        audioPart = { inlineData: { mimeType, data: await blobToBase64(file) } }
      } else {
        const uploaded = await uploadToGeminiFilesAPI(apiKey, file, mimeType, fileName, onProgress, signal)
        uploadedFileName = uploaded.name
        audioPart = { fileData: { mimeType, fileUri: uploaded.uri } }
      }

      try {
        onProgress?.('AI 正在轉譯逐字稿並分辨發言人...', 60)
        const { entries, incomplete } = await transcribeAudio(audioPart, [], (reached) =>
          onProgress?.(`音檔較長，已轉譯到 ${formatTimecode(reached)}，繼續處理後段...`, 65)
        )
        if (incomplete) {
          const last = entries.reduce((max, t) => Math.max(max, Number(t.timestampSec) || 0), 0)
          warnings.push(`逐字稿只完成到音檔約 ${formatTimecode(last)}，後段請分割音檔後再轉譯。`)
        }
        transcript = toTranscriptEntries(entries, offsetSec, glossary, true)
      } finally {
        // Best-effort cleanup of temporary uploaded file on Gemini
        if (uploadedFileName) cleanupGeminiFiles(apiKey, [uploadedFileName])
      }
    }
  } else {
    // OpenAI-compatible path: speech-to-text -> LLM refinement in batches
    const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
    const apiKey = settings.openaiApiKey.trim()
    onProgress?.('準備音檔並送出語音轉譯...', 15)
    const speech = await transcribeWithOpenAI({
      baseUrl,
      apiKey,
      file,
      fileName,
      meetingTitle,
      glossary,
      signal,
      onProgress: (done, total) =>
        onProgress?.(`語音轉譯中 (${done}/${total})...`, 15 + Math.round((done / total) * 30)),
    })
    warnings.push(...speech.warnings)
    const segments: RawTranscriptEntry[] = speech.lines.map((l) => ({ ...l, speaker: '發言人', role: '未指定' }))

    const batches: RawTranscriptEntry[][] = []
    let size = Infinity
    for (const seg of segments) {
      if (size + seg.text.length > REFINE_BATCH_CHARS) {
        batches.push([])
        size = 0
      }
      batches[batches.length - 1].push(seg)
      size += seg.text.length
    }

    transcript = []
    let unrefined = 0
    for (const [i, batch] of batches.entries()) {
      if (signal?.aborted) throw createUserAbortError()
      onProgress?.(`AI 精修逐字稿 (${i + 1}/${batches.length})...`, 45 + Math.round((i / batches.length) * 25))
      const lines = batch.map((t) => `[${Math.round(t.timestampSec)}] ${t.text}`).join('\n')
      let refined: RawTranscriptEntry[] | null = null
      try {
        const { value, truncated } = parseModelJson<{ transcript?: RawTranscriptEntry[] }>(
          await callOpenAICompatibleText(
            settings,
            `請為會議「${meetingTitle}」的語音辨識結果修正錯字與標點，統一為繁體中文，並判斷發言人。不要省略或摘要。每行開頭的數字是該行起始的 timestampSec；一行內有多人發言時請依發言人拆開，並依順序估計時間。\n${transcriptRules}\n\n【語音辨識內容】\n${lines}`,
            true,
            signal
          )
        )
        if (!truncated && value.transcript?.length) refined = value.transcript
      } catch (err) {
        if (isAbortError(err)) throw err
        // The raw recognition text is kept below
      }
      if (!refined) unrefined += 1
      transcript.push(...toTranscriptEntries(refined ?? batch, offsetSec, glossary, refined !== null))
    }
    if (unrefined > 0) {
      warnings.push(`${unrefined} 段逐字稿未能由 AI 精修，已保留原始辨識內容。`)
    }
  }

  if (!transcript.length) {
    return { questions: [], summaryPatch: {}, warnings: [...warnings, '音檔中沒有辨識到發言內容。'] }
  }
  // Without known pieces, never claim more than the transcript actually reached
  params.onTranscript(
    transcript,
    covered ?? [
      { startSec: offsetSec, endSec: transcript.reduce((max, t) => Math.max(max, t.timestampSec), offsetSec) + 1 },
    ]
  )

  if (signal?.aborted) throw createUserAbortError()
  onProgress?.('AI 正在抽取委員意見、回覆草稿與會議重點...', 82)
  try {
    const transcriptLines = await fitTranscript(
      settings,
      transcript.map((t) => `[${t.timestampSec}] ${t.speaker}(${t.role}): ${t.text}`),
      signal
    )
    const raw = await callLLMText(
      settings,
      `你是台灣資深公共工程／交通／城鄉規劃顧問的審查會議秘書。請閱讀會議「${meetingTitle}」的逐字稿（每行開頭的數字是 timestampSec），輸出結構化 JSON（繁體中文台灣用語）。

特別注意：
1. 委員常連續條列第 1、2、3... 點並提到具體頁碼（如計畫書第 9 頁、目錄第三大項）、評估表分數、或法規民國年份（如 114 年版、113 年 1 月版），請逐條拆解為獨立的 questions 項目，絕對不要合併或遺漏。
2. 如果附近有「團隊旁白」線索（例如「這版已更新」「前陣子改過了」），請填入對應問題的 teamHint，並在 spokenReplyDraft 結合參考資料與旁白線索，寫出禮貌、精準、可直接於現場朗讀的口頭回覆。
3. 下列提問已在追蹤清單中，請勿重複列入 questions：
${(params.existingQuestions || []).map((q) => `- ${q.questionText}`).join('\n') || '（尚無）'}
${context}${buildReferencePrompt(referenceDocs, transcriptLines)}
請嚴格回傳以下 JSON 格式（不要包含任何多餘說明文字）：
{
  "executiveSummary": "200字內的會議重點摘要",
  "keyDecisions": [{ "text": "決議事項", "sourceQuote": "逐字稿中的原話，一字不改抄錄 10～40 字，找不到就填空字串" }],
  "policyHighlights": ["政策方向或跨單位協調重點"],
  "actionItems": [
    { "horizon": "立即辦理|短期|中期|長期", "task": "具體待辦工作", "owner": "負責組別", "dueDate": "建議期程" }
  ],
  "questions": [
    {
      "timestampSec": 120,
      "speaker": "審查委員 A",
      "category": "數據核對|法規更新|章節缺漏|評分修正|經費期程|政策方向|現場協調|一般意見",
      "pageRef": "對應頁碼或章節（無則空字串）",
      "regulationRef": "法規名稱與年份（無則空字串）",
      "questionText": "精準具體的委員審查意見或提問",
      "sourceQuote": "逐字稿中的原話，一字不改抄錄 10～40 字，找不到就填空字串",
      "teamHint": "團隊旁白線索（無則空字串）",
      "spokenReplyDraft": "適合現場口頭回覆的完整說帖（禮貌、有條理、2-4 句）",
      "formalResponse": "適合填入公部門審查意見回覆對照表的正式辦理情形（以『遵照辦理。...』或『敬悉。...』開頭）"
    }
  ]
}

【會議逐字稿】
${transcriptLines}`,
      true,
      signal
    )
    const { value, truncated } = parseModelJson<AudioAnalysisPayload>(raw)
    if (truncated) warnings.push('委員意見較多，AI 回覆未完整，請對照逐字稿檢查是否有遺漏。')
    return { ...mapAnalysisToRecords(value, glossary), warnings }
  } catch (err) {
    if (isAbortError(err)) throw err
    const reason = err instanceof Error ? err.message : '未知錯誤'
    warnings.push(`委員意見與摘要未能產生（${reason}），可稍後在「會議現場」重新抓取提問。`)
    return { questions: [], summaryPatch: {}, warnings }
  }
}

function mapAnalysisToRecords(
  parsed: AudioAnalysisPayload,
  glossary: GlossaryTerm[]
): { questions: CommitteeQuestion[]; summaryPatch: Partial<MeetingSummary> } {
  const now = Date.now()
  const questions: CommitteeQuestion[] = (parsed.questions || []).map((q, idx) => ({
    id: generateId('q'),
    orderNo: idx + 1,
    timestampSec: Math.max(0, Math.round(q.timestampSec || 0)),
    speaker: q.speaker || '審查委員',
    category: normalizeCategory(q.category),
    pageRef: q.pageRef || '',
    regulationRef: q.regulationRef || '',
    questionText: applyGlossaryCorrections(q.questionText || '', glossary),
    teamHint: q.teamHint || '',
    spokenReplyDraft: applyGlossaryCorrections(q.spokenReplyDraft || '', glossary),
    formalResponse: applyGlossaryCorrections(q.formalResponse || '', glossary),
    revisedPage: q.pageRef || '',
    owner: '',
    status: 'pending',
    createdAt: now + idx,
    sourceQuote: q.sourceQuote || '',
  }))

  const summaryPatch: Partial<MeetingSummary> = {}
  if (parsed.executiveSummary) summaryPatch.executiveSummary = parsed.executiveSummary
  if (parsed.keyDecisions?.length) Object.assign(summaryPatch, splitDecisions(parsed.keyDecisions))
  if (parsed.policyHighlights?.length) summaryPatch.policyHighlights = parsed.policyHighlights
  if (parsed.actionItems?.length) {
    summaryPatch.actionItems = parsed.actionItems.map((a) => ({
      id: generateId('act'),
      horizon: a.horizon || '短期',
      task: a.task,
      owner: a.owner || '專案團隊',
      dueDate: a.dueDate || '會後確認',
      done: false,
    }))
  }

  return { questions, summaryPatch }
}

/**
 * Extract committee questions from live transcript (AI mode or smart local fallback).
 */
export async function extractQuestionsFromLiveTranscript(params: {
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
  signal?: AbortSignal
}): Promise<{
  refinedEntries?: Array<{ id: string; text: string; role: SpeakerRole; speaker: string }>
  newQuestions: CommitteeQuestion[]
  usedLocalFallback: boolean
}> {
  const { meeting, settings, glossary, signal } = params
  if (!meeting.transcript.length) {
    return { newQuestions: [], usedLocalFallback: true }
  }

  if (!hasConfiguredAIKey(settings)) {
    return {
      newQuestions: extractQuestionsLocally(meeting, glossary),
      usedLocalFallback: true,
    }
  }

  // Already refined entries are context only: echoing hours of text back would hit the output limit
  const transcriptBlock = await fitTranscript(
    settings,
    meeting.transcript.map(
      (t) =>
        `{"id":"${t.id}","time":"${formatTimecode(t.timestampSec)}","sec":${t.timestampSec},"speaker":"${t.speaker}","role":"${t.role}","refined":${Boolean(t.isRefined)},"text":${JSON.stringify(t.text)}}`
    ),
    signal
  )

  const existingSummary = meeting.questions
    .map((q) => `#${q.orderNo} (${q.speaker}): ${q.questionText}`)
    .join('\n')

  const prompt = `你是台灣工程顧問審查會議即時助理。以下是剛透過瀏覽器語音辨識產生的現場逐字稿（可能有些錯字或未標點）。
請完成兩件事：
1. 只針對 "refined":false 的句子放入 refinedEntries（"refined":true 的句子僅供參考，請勿回傳），根據專業術語詞庫修正錯字、加上正確標點，並判斷哪些屬於「審查委員／主席長官」正式意見，哪些屬於「團隊旁白」。
2. 擷取尚未列在「已追蹤提問」中的新委員／長官提問與審查意見（若有第1點、第2點...請逐條拆開），同時產出適合現場立刻口頭回覆的 spokenReplyDraft 與公部門對照表 formalResponse。

【會議名稱】${meeting.title}
【目前已追蹤的提問（請勿重複抽取相同問題）】
${existingSummary || '（尚無）'}
${buildParticipantsPrompt(meeting.participants, meeting.expectedParticipantCount)}${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs, meeting.transcript.map((t) => t.text).join('\n'))}
【現場逐字稿】
${transcriptBlock}

請嚴格回傳 JSON：
{
  "refinedEntries": [
    { "id": "原id", "speaker": "發言者", "role": "審查委員|主席／長官|業務單位|我方團隊|團隊旁白|未指定", "text": "修正標點與專業術語後的句子" }
  ],
  "newQuestions": [
    {
      "timestampSec": 0,
      "speaker": "審查委員",
      "category": "數據核對|法規更新|章節缺漏|評分修正|經費期程|政策方向|現場協調|一般意見",
      "pageRef": "頁碼或章節",
      "regulationRef": "法規名稱與年份",
      "questionText": "清楚條列的委員意見",
      "sourceQuote": "逐字稿中的原話，一字不改抄錄 10～40 字，找不到就填空字串",
      "teamHint": "團隊旁白線索（若無留空）",
      "spokenReplyDraft": "現場可直接朗讀的口頭回覆要點",
      "formalResponse": "公部門審查意見回覆對照表文字"
    }
  ]
}`

  const raw = await callLLMText(settings, prompt, true, signal)
  const parsed = safeParseJson<{
    refinedEntries?: Array<{ id: string; text: string; role: SpeakerRole; speaker: string }>
    newQuestions?: Array<Partial<CommitteeQuestion>>
  }>(raw)

  const startOrder = meeting.questions.length + 1
  const now = Date.now()
  const newQuestions: CommitteeQuestion[] = (parsed.newQuestions || []).map((q, idx) => ({
    id: generateId('q'),
    orderNo: startOrder + idx,
    timestampSec: Math.max(0, Math.round(q.timestampSec || 0)),
    speaker: q.speaker || '審查委員',
    category: normalizeCategory(q.category),
    pageRef: q.pageRef || '',
    regulationRef: q.regulationRef || '',
    questionText: applyGlossaryCorrections(q.questionText || '', glossary),
    teamHint: q.teamHint || '',
    spokenReplyDraft: applyGlossaryCorrections(q.spokenReplyDraft || '', glossary),
    formalResponse: applyGlossaryCorrections(q.formalResponse || '', glossary),
    revisedPage: q.pageRef || '',
    owner: '',
    status: 'pending',
    createdAt: now + idx,
    sourceQuote: q.sourceQuote || '',
  }))

  return {
    refinedEntries: parsed.refinedEntries?.map((r) => ({
      ...r,
      role: normalizeRole(r.role),
      text: applyGlossaryCorrections(r.text, glossary),
    })),
    newQuestions,
    usedLocalFallback: false,
  }
}

function extractQuestionsLocally(meeting: Meeting, glossary: GlossaryTerm[]): CommitteeQuestion[] {
  const keywords = /(第一點|第二點|第三點|第四點|第五點|第六點|建議|請修正|請補|確認|核對|更新|缺|評估表|第\s*\d+\s*頁|分數|法規|要點|規則|目標|怎麼|為何|請問|\?|？)/
  const existingTexts = new Set(meeting.questions.map((q) => q.questionText.slice(0, 14)))
  const existingTimestamps = new Set(meeting.questions.map((q) => q.timestampSec))
  const results: CommitteeQuestion[] = []
  let nextOrder = meeting.questions.length + 1

  for (const entry of meeting.transcript) {
    if (entry.role === '團隊旁白' || entry.role === '我方團隊') continue
    const cleanText = applyGlossaryCorrections(entry.text.trim(), glossary)
    if (cleanText.length < 8) continue
    if (!keywords.test(cleanText)) continue
    if (existingTimestamps.has(entry.timestampSec) || existingTexts.has(cleanText.slice(0, 14))) continue

    const pageMatch = cleanText.match(/第\s*\d+\s*頁|P\.\s*\d+|目錄|評估表|第[一二三四五六七八九十]+大項/i)
    const regMatch = cleanText.match(/(?:規則|要點|辦法|計畫|條例)[^，。；]{0,12}/)
    let category: QuestionCategory = '一般意見'
    if (/法規|規則|要點|113年|114年|115年|版本/.test(cleanText)) category = '法規更新'
    else if (/交通量|數據|核對|一致|統計/.test(cleanText)) category = '數據核對'
    else if (/缺|漏|目錄|大項|標題|修正為/.test(cleanText)) category = '章節缺漏'
    else if (/分|評估表|加分|評分/.test(cleanText)) category = '評分修正'
    else if (/經費|預算|期程|分期/.test(cleanText)) category = '經費期程'
    else if (/政策|中央|地方|短期|中期|長期/.test(cleanText)) category = '政策方向'

    results.push({
      id: generateId('q'),
      orderNo: nextOrder++,
      timestampSec: entry.timestampSec,
      speaker: entry.speaker || '審查委員',
      category,
      pageRef: pageMatch ? pageMatch[0] : '',
      regulationRef: regMatch ? regMatch[0] : '',
      questionText: cleanText,
      teamHint: '',
      spokenReplyDraft: `感謝${entry.speaker || '委員'}指正。針對您提到的「${cleanText.slice(0, 32)}${cleanText.length > 32 ? '…' : ''}」部分，團隊將立即核對原始資料並於修正版完整補充說明。`,
      formalResponse: `遵照辦理。已針對委員所提意見完成核對與補充修正，詳見修正版報告相關章節。`,
      revisedPage: pageMatch ? pageMatch[0] : '',
      owner: '',
      status: 'pending',
      createdAt: Date.now() + nextOrder,
    })
  }
  return results
}

export async function generateSpokenReplyForQuestion(params: {
  question: CommitteeQuestion
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
}): Promise<{ spokenReplyDraft: string; formalResponse: string; usedLocalFallback: boolean }> {
  const { question, meeting, settings, glossary } = params

  if (!hasConfiguredAIKey(settings)) {
    const refHint = meeting.referenceDocs[0]?.content.slice(0, 80)
    const teamClause = question.teamHint ? `依據團隊現場確認（${question.teamHint}），` : ''
    const pageClause = question.pageRef ? `針對「${question.pageRef}」` : '針對此項意見'
    return {
      spokenReplyDraft: `感謝${question.speaker}寶貴意見。${pageClause}，${teamClause}團隊將立即檢核相關數據與法規版本並進行修正${refHint ? '（並對照計畫書核心數據更新）' : ''}，會後亦將於審查意見回覆對照表中逐項詳列辦理情形。`,
      formalResponse: `遵照辦理。${pageClause}已依委員意見完成核對與修正${question.teamHint ? `（${question.teamHint}）` : ''}，修正內容詳見報告修正頁次。`,
      usedLocalFallback: true,
    }
  }

  // The discussion around this question, which may be long past when the reply is written
  const after = meeting.transcript.findIndex((t) => t.timestampSec > question.timestampSec)
  const at = after < 0 ? meeting.transcript.length : after
  const recentContext = meeting.transcript
    .slice(Math.max(0, at - 12), at + 12)
    .map((t) => `[${formatTimecode(t.timestampSec)}] ${t.speaker}(${t.role}): ${t.text}`)
    .join('\n')

  const prompt = `你是台灣工程顧問團隊的專案主持人，現在正坐在審查會議現場，即將起立口頭回覆委員／長官的提問。
請根據以下資訊，生成：
1. spokenReplyDraft：適合現場直接朗讀的「口頭回覆小抄」（繁體中文，語氣誠懇專業、不卑不亢，結構包含：① 致謝破題、② 結合參考資料與團隊旁白線索的具體回應、③ 具體修正或會後補件承諾，約 80～150 字）。
2. formalResponse：適合填入公部門「審查意見與辦理情形對照表」的書面回覆（以「遵照辦理。」或「敬悉。」開頭，簡潔正式，約 40～90 字）。

【會議名稱】${meeting.title}
【委員／長官】${question.speaker}
【意見分類】${question.category}
【對應頁碼／章節】${question.pageRef || '未註明'}
【法規／標準】${question.regulationRef || '無'}
【委員意見】${question.questionText}
【團隊旁白線索】${question.teamHint || '無'}
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs, `${question.pageRef} ${question.questionText} ${question.regulationRef} ${question.teamHint}`)}
【這項意見前後的會議對話】
${recentContext || '（無）'}

請僅回傳 JSON：
{
  "spokenReplyDraft": "...",
  "formalResponse": "..."
}`

  const raw = await callLLMText(settings, prompt, true, undefined, {
    type: 'OBJECT',
    properties: {
      spokenReplyDraft: { type: 'STRING' },
      formalResponse: { type: 'STRING' },
    },
    required: ['spokenReplyDraft', 'formalResponse'],
  })
  const parsed = safeParseJson<{ spokenReplyDraft?: string; formalResponse?: string }>(raw)
  return {
    spokenReplyDraft: parsed.spokenReplyDraft || question.spokenReplyDraft,
    formalResponse: parsed.formalResponse || question.formalResponse,
    usedLocalFallback: false,
  }
}

export async function generateFullMeetingSummary(params: {
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
  signal?: AbortSignal
}): Promise<{ summary: MeetingSummary; usedLocalFallback: boolean }> {
  const { meeting, settings, glossary, signal } = params

  if (!hasConfiguredAIKey(settings)) {
    const pendingCount = meeting.questions.filter((q) => q.status !== 'answered').length
    const decisions = meeting.questions
      .slice(0, 5)
      .map((q) => `針對「${q.pageRef || q.category}」：${q.questionText.slice(0, 60)}`)
    const actionItems: ActionItem[] = meeting.questions.map((q) => ({
      id: generateId('act'),
      horizon: q.category === '政策方向' ? '中期' : '短期',
      task: `${q.pageRef ? `[${q.pageRef}] ` : ''}${q.questionText.slice(0, 70)}`,
      owner: q.owner || '專案團隊',
      dueDate: '會後 5 日內',
      done: q.status === 'answered',
    }))

    return {
      summary: {
        executiveSummary: `本會議「${meeting.title}」共收錄 ${meeting.transcript.length} 段對話紀錄與 ${meeting.questions.length} 項委員／長官審查意見（目前尚有 ${pendingCount} 項待回覆／待修正）。建議至「設定與詞庫」填入免費 Gemini API Key，即可啟用深度 AI 語意統整與長錄音高精度轉譯。`,
        keyDecisions: decisions.length ? decisions : ['已完成會議紀錄整理，待團隊確認後續辦理期程。'],
        policyHighlights: meeting.questions
          .filter((q) => q.category === '政策方向' || q.regulationRef)
          .map((q) => `${q.regulationRef ? `[${q.regulationRef}] ` : ''}${q.questionText.slice(0, 80)}`),
        actionItems,
        updatedAt: Date.now(),
      },
      usedLocalFallback: true,
    }
  }

  const transcriptBlock = await fitTranscript(
    settings,
    meeting.transcript.map((t) => `[${formatTimecode(t.timestampSec)}] ${t.speaker}(${t.role}): ${t.text}`),
    signal
  )

  const questionsBlock = meeting.questions
    .map(
      (q) =>
        `#${q.orderNo} [${q.category}] ${q.speaker} (${q.pageRef || '無頁碼'}): ${q.questionText} | 辦理情形：${q.formalResponse || '尚待補齊'}`
    )
    .join('\n')

  const prompt = `你是台灣資深工程顧問與公部門審查會議秘書，請將以下會議資料統整為正式的會議紀錄摘要（繁體中文台灣用語）。
請務必將後續推動與修正事項依「立即辦理／短期／中期／長期」分類清楚。

【會議名稱】${meeting.title}（${meeting.meetingType}，日期：${meeting.dateStr}）
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs, `${questionsBlock}\n${transcriptBlock}`)}
【已彙整委員意見】
${questionsBlock || '（尚無）'}

【會議逐字稿】
${transcriptBlock || '（尚無）'}

請嚴格回傳 JSON：
{
  "executiveSummary": "150-250字精煉高階會議摘要",
  "keyDecisions": [{ "text": "重要決議與共識", "sourceQuote": "逐字稿中的原話，一字不改抄錄 10～40 字，找不到就填空字串" }],
  "policyHighlights": ["政策方向、法令依據或中央地方協調重點"],
  "actionItems": [
    { "horizon": "立即辦理|短期|中期|長期", "task": "具體可執行工作項目", "owner": "負責組別/角色", "dueDate": "建議完成期程" }
  ]
}`

  const raw = await callLLMText(settings, prompt, true, signal)
  const parsed = safeParseJson<{
    executiveSummary?: string
    keyDecisions?: RawDecision[]
    policyHighlights?: string[]
    actionItems?: Array<{
      horizon?: '短期' | '中期' | '長期' | '立即辦理'
      task?: string
      owner?: string
      dueDate?: string
    }>
  }>(raw)

  return {
    summary: {
      executiveSummary: parsed.executiveSummary || '',
      ...splitDecisions(parsed.keyDecisions),
      policyHighlights: parsed.policyHighlights || [],
      actionItems: (parsed.actionItems || []).map((a) => ({
        id: generateId('act'),
        horizon: a.horizon || '短期',
        task: a.task || '',
        owner: a.owner || '專案團隊',
        dueDate: a.dueDate || '會後確認',
        done: false,
      })),
      updatedAt: Date.now(),
    },
    usedLocalFallback: false,
  }
}

// =========================================================================
// REVIEWER MODE AI ENGINE (審查委員模式：書面預審 ＋ 現場口頭vs書面交叉比對)
// =========================================================================

function normalizeReviewerCategory(cat?: string): ReviewerCategory {
  const valid: ReviewerCategory[] = [
    '數據矛盾',
    '法規過舊',
    '架構缺漏',
    '執行風險',
    '經費效益',
    '設計合理性',
    '一般疑問',
  ]
  if (cat && valid.includes(cat as ReviewerCategory)) return cat as ReviewerCategory
  return '一般疑問'
}

function normalizeSeverity(sev?: string): ReviewSeverity {
  if (sev === '高' || sev === '中' || sev === '低') return sev
  return '中'
}

interface ReviewerAIResponse {
  inquiries?: Array<{
    timestampSec?: number
    category?: string
    severity?: string
    pageRef?: string
    evidenceGap?: string
    questionDraft?: string
    formalComment?: string
  }>
}

// Reuse uploaded PDF URIs across digest / pre-review / live cross-check within a session (Gemini keeps files 48 h)
const PDF_URI_TTL_MS = 46 * 60 * 60 * 1000
const uploadedPdfCache = new Map<string, { uri: string; name: string; expiresAt: number }>()

/** Deletes all session-cached Gemini Files API uploads (e.g., when clearing sensitive data or switching keys). */
export function clearCachedGeminiFiles(apiKey: string): void {
  const names = [...uploadedPdfCache.values()].map((v) => v.name)
  uploadedPdfCache.clear()
  if (apiKey.trim() && names.length) cleanupGeminiFiles(apiKey.trim(), names)
}

async function prepareReferencePartsForGemini(
  apiKey: string,
  referenceFiles: ReferenceFileRecord[],
  onProgress?: AudioProgressCallback,
  signal?: AbortSignal
): Promise<{ parts: Array<Record<string, unknown>> }> {
  const parts: Array<Record<string, unknown>> = []

  for (let i = 0; i < referenceFiles.length; i += 1) {
    if (signal?.aborted) throw createUserAbortError()
    const rf = referenceFiles[i]
    const mime = rf.mimeType || 'application/pdf'
    const progressBase = 15 + Math.round((i / Math.max(1, referenceFiles.length)) * 40)

    if (rf.blob.size <= 10 * 1024 * 1024) {
      onProgress?.(`讀取書面資料 (${i + 1}/${referenceFiles.length})：${rf.fileName}...`, progressBase)
      const base64 = await blobToBase64(rf.blob)
      parts.push({ inlineData: { mimeType: mime, data: base64 } })
    } else {
      const cacheKey = `${apiKey.slice(-6)}:${rf.id}:${rf.sizeBytes}`
      const cached = uploadedPdfCache.get(cacheKey)
      if (cached && cached.expiresAt > Date.now()) {
        onProgress?.(`沿用已上傳的 PDF (${i + 1}/${referenceFiles.length})：${rf.fileName}...`, progressBase + 20)
        parts.push({ fileData: { mimeType: mime, fileUri: cached.uri } })
      } else {
        onProgress?.(`上傳大型 PDF (${i + 1}/${referenceFiles.length})：${rf.fileName}...`, progressBase)
        const uploaded = await uploadToGeminiFilesAPI(apiKey, rf.blob, mime, rf.fileName, onProgress, signal)
        uploadedPdfCache.set(cacheKey, { ...uploaded, expiresAt: Date.now() + PDF_URI_TTL_MS })
        parts.push({ fileData: { mimeType: mime, fileUri: uploaded.uri } })
      }
    }
  }

  return { parts }
}

/** Gemini gets the PDFs themselves in reviewer mode, so their digests would only repeat them. */
function withoutAttached(docs: ReferenceDoc[], settings: AISettings): ReferenceDoc[] {
  return settings.provider === 'gemini' ? docs.filter((d) => !d.sourceFileId) : docs
}

function cleanupGeminiFiles(apiKey: string, fileNames: string[]): void {
  for (const name of fileNames) {
    fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
      method: 'DELETE',
      headers: { 'x-goog-api-key': apiKey },
    }).catch(() => {})
  }
}

const MAX_DIGEST_PASSES = 12

/** Reads an uploaded PDF once and keeps its key facts per page, so every later reply can quote them. */
export async function digestReferenceFile(params: {
  file: ReferenceFileRecord
  settings: AISettings
  glossary: GlossaryTerm[]
  onProgress?: AudioProgressCallback
  signal?: AbortSignal
}): Promise<{ content: string; pages: number; incomplete: boolean }> {
  const { file, settings, glossary, onProgress, signal } = params
  const apiKey = settings.geminiApiKey.trim()
  if (settings.provider !== 'gemini' || !apiKey) {
    throw new Error('擷取 PDF 重點需要 Gemini API Key，請先到「設定與詞庫」填入。')
  }
  const { parts } = await prepareReferencePartsForGemini(apiKey, [file], onProgress, signal)
  const pages = new Map<number, string>()
  let incomplete = true

  for (let pass = 0; pass < MAX_DIGEST_PASSES; pass += 1) {
    if (signal?.aborted) throw createUserAbortError()
    const last = pages.size ? Math.max(...pages.keys()) : 0
    onProgress?.(last ? `已讀到第 ${last} 頁，繼續...` : 'AI 正在逐頁擷取重點...', Math.min(90, 60 + pass * 5))
    let batch: Array<{ page: number; label?: string; points: string }>
    let truncated: boolean
    try {
      const res = await postGeminiGenerateContent(
        apiKey,
        settings.geminiModel || DEFAULT_GEMINI_MODEL,
        {
          contents: [
            {
              role: 'user',
              parts: [
                ...parts,
                {
                  text: `請逐頁擷取這份「${file.docKind}」的重點，供審查會議回覆時查找引用（繁體中文台灣用語）。
- ${last ? `前 ${last} 頁已完成，請從 PDF 的第 ${last + 1} 頁開始，直到最後一頁。` : '從第 1 頁開始，直到最後一頁。'}
- 每頁 200 字以內，優先保留章節標題、數字與單位、表格與圖的結論、法規名稱與年份、期程、經費、結論與承諾。
- 只寫頁面上有的內容，看不清楚就寫「（無法辨識）」。空白頁略過。
- page 是 PDF 的實際頁序（第一頁為 1）；label 是頁面上印的頁碼，沒有就填空字串。
${buildGlossaryPrompt(glossary)}
請嚴格回傳 JSON：{"pages":[{"page":1,"label":"","points":"重點"}]}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        },
        '擷取 PDF 重點',
        { onWait: (sec) => onProgress?.(`AI 伺服器忙碌，${sec} 秒後自動重試...`, 60), signal }
      )
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
      }
      const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
      const parsed = parseModelJson<{ pages?: typeof batch }>(raw)
      batch = parsed.value.pages || []
      truncated = parsed.truncated
    } catch (err) {
      if (isAbortError(err)) throw err
      if (!pages.size) throw err
      break
    }

    let added = 0
    for (const item of batch) {
      const page = Math.round(Number(item?.page))
      const points = String(item?.points ?? '').replace(/\s+/g, ' ').trim()
      if (!(page > last) || !points || pages.has(page)) continue
      const label = String(item.label ?? '').trim()
      const name = label && label !== String(page) ? `P.${label}（PDF 第 ${page} 頁）` : `P.${page}`
      pages.set(page, `${name}：${points}`)
      added += 1
    }
    if (!truncated) {
      incomplete = false
      break
    }
    if (!added) break
  }

  if (!pages.size) throw new Error('沒有從這份 PDF 讀到內容，請確認檔案未加密或損毀。')
  const content = [...pages.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => text).join('\n')
  return { content, pages: pages.size, incomplete }
}

export async function runPreMeetingPDFReview(params: {
  meeting: Meeting
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onProgress?: AudioProgressCallback
  signal?: AbortSignal
}): Promise<{ inquiries: ReviewerInquiry[]; usedLocalFallback: boolean }> {
  const { meeting, referenceFiles, settings, glossary, onProgress, signal } = params

  if (!referenceFiles.length && !meeting.referenceDocs.length) {
    throw new Error('請先上傳至少一份 PDF 報告書／簡報，或在「事前參考資料」貼上書面重點後再執行書面預審。')
  }

  if (!hasConfiguredAIKey(settings)) {
    const baseOrder = (meeting.reviewerInquiries || []).length + 1
    const docNames = [
      ...referenceFiles.map((f) => `${f.docKind}《${f.fileName}》`),
      ...meeting.referenceDocs.map((d) => `《${d.title}》`),
    ].join('、')
    return {
      inquiries: [
        {
          id: generateId('ri'),
          orderNo: baseOrder,
          timestampSec: 0,
          source: 'pre-review',
          category: '數據矛盾',
          severity: '高',
          pageRef: '摘要與內文數據表',
          evidenceGap: `本地離線模式已建立預審檢核範本（參考檔案：${docNames}）；填入免費 Gemini API Key 即可自動精讀 PDF 內頁抓漏。`,
          questionDraft: '第一點，請簡報單位確認報告書摘要數據、評估表分數與內文各章節統計表格是否完全一致。',
          formalComment: '請檢核報告書前後章節數據、評估指標與附表是否一致，如有誤植請一併修正。',
          presenterReply: '',
          status: 'to-ask',
          createdAt: Date.now(),
        },
        {
          id: generateId('ri'),
          orderNo: baseOrder + 1,
          timestampSec: 0,
          source: 'pre-review',
          category: '法規過舊',
          severity: '中',
          pageRef: '法令依據章節',
          evidenceGap: '建議核對全書引用法規與設計規範是否為 113～115 年最新版本。',
          questionDraft: '第二點，請確認本案引用之相關交通與工程法規標準是否皆已更新至最新修訂版本。',
          formalComment: '請全面檢視報告書引用之法令與設計規範年份，並更新為現行最新版本。',
          presenterReply: '',
          status: 'to-ask',
          createdAt: Date.now() + 1,
        },
      ],
      usedLocalFallback: true,
    }
  }

  const existingList = (meeting.reviewerInquiries || [])
    .map((ri) => `#${ri.orderNo} [${ri.category}] (${ri.pageRef}): ${ri.formalComment}`)
    .join('\n')

  const fileManifest = referenceFiles
    .map((f, i) => `${i + 1}. [${f.docKind}] ${f.fileName}`)
    .join('\n')

  const prompt = `你現在的角色是「台灣資深工程／交通／城鄉規劃審查委員」的專業幕僚，正在開會前幫委員精讀廠商提送的書面報告書與簡報，產出銳利、專業、有建設性的「書面初審提問清單」（使用繁體中文台灣用語）。

【審查案件】${meeting.title}（案號：${meeting.projectCode || '未填'}，類型：${meeting.meetingType}）
【本次上傳的書面附件】
${fileManifest || '（僅文字參考資料）'}
【已建立的審查意見（請勿重複相同項目）】
${existingList || '（尚無）'}
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(withoutAttached(meeting.referenceDocs, settings), fileManifest)}

請從以下 4 大專業雷達深度檢視書面資料，產出 5～8 條最具價值的審查疑問：
1. 【數據矛盾】：前後頁數值、表格、評估表總分、交通量服務水準或經費加總是否互相打架。
2. 【法規過舊】：引用之法規、設置規則、審核要點是否仍停留在舊年度（應留意現行最新 113～115 年修訂版）。
3. 【架構缺漏】：是否漏列必要章節標題、預期效益量化指標、短／中／長期推動期程、或上位計畫（如國土空間發展策略）銜接說明。
4. 【執行風險／經費效益／設計合理性】：用地取得、拆遷、跨河／橋梁安全、維管權責分工或分期經費控管有無盲點。

請嚴格回傳 JSON：
{
  "inquiries": [
    {
      "category": "數據矛盾|法規過舊|架構缺漏|執行風險|經費效益|設計合理性|一般疑問",
      "severity": "高|中|低",
      "pageRef": "精確標註對應頁碼或章節（例如：報告書 P.9、評估表）",
      "evidenceGap": "簡明指出書面資料中發現的具體問題、矛盾或漏失點",
      "questionDraft": "適合委員在審查會現場直接照唸的口頭提問稿（條理分明、語氣專業且具建設性，2-4句）",
      "formalComment": "適合填入正式「委員審查意見單」的書面審查意見（精煉正式，1-3句）"
    }
  ]
}`

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim()
    const model = settings.geminiModel || DEFAULT_GEMINI_MODEL
    const { parts } = await prepareReferencePartsForGemini(apiKey, referenceFiles, onProgress, signal)
    onProgress?.('AI 委員幕僚正在精讀報告書與簡報、交叉核對數據與法規...', 68)
    const res = await postGeminiGenerateContent(
      apiKey,
      model,
      {
        contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: 'application/json',
        },
      },
      'Gemini 書面預審失敗',
      { signal }
    )
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    onProgress?.('彙整條列式初審提問清單...', 92)
    const parsed = safeParseJson<ReviewerAIResponse>(rawText)
    const startOrder = (meeting.reviewerInquiries || []).length + 1
    const now = Date.now()

    return {
      inquiries: (parsed.inquiries || []).map((item, idx) => ({
        id: generateId('ri'),
        orderNo: startOrder + idx,
        timestampSec: 0,
        source: 'pre-review',
        category: normalizeReviewerCategory(item.category),
        severity: normalizeSeverity(item.severity),
        pageRef: item.pageRef || '',
        evidenceGap: applyGlossaryCorrections(item.evidenceGap || '', glossary),
        questionDraft: applyGlossaryCorrections(item.questionDraft || '', glossary),
        formalComment: applyGlossaryCorrections(item.formalComment || '', glossary),
        presenterReply: '',
        status: 'to-ask',
        createdAt: now + idx,
      })),
      usedLocalFallback: false,
    }
  } else {
    if (referenceFiles.length > 0 && !meeting.referenceDocs.length) {
      throw new Error('OpenAI 相容模式暫不支援直傳 PDF 檔案，請切換為 Google Gemini API（免費），或將重點文字貼入「事前參考資料」。')
    }
    onProgress?.('AI 正在分析文字參考資料...', 60)
    const raw = await callOpenAICompatibleText(settings, prompt, true, signal)
    const parsed = safeParseJson<ReviewerAIResponse>(raw)
    const startOrder = (meeting.reviewerInquiries || []).length + 1
    const now = Date.now()
    return {
      inquiries: (parsed.inquiries || []).map((item, idx) => ({
        id: generateId('ri'),
        orderNo: startOrder + idx,
        timestampSec: 0,
        source: 'pre-review',
        category: normalizeReviewerCategory(item.category),
        severity: normalizeSeverity(item.severity),
        pageRef: item.pageRef || '',
        evidenceGap: applyGlossaryCorrections(item.evidenceGap || '', glossary),
        questionDraft: applyGlossaryCorrections(item.questionDraft || '', glossary),
        formalComment: applyGlossaryCorrections(item.formalComment || '', glossary),
        presenterReply: '',
        status: 'to-ask',
        createdAt: now + idx,
      })),
      usedLocalFallback: false,
    }
  }
}

export async function crossCheckLivePresentationForReviewer(params: {
  meeting: Meeting
  referenceFiles: ReferenceFileRecord[]
  settings: AISettings
  glossary: GlossaryTerm[]
  onProgress?: AudioProgressCallback
  signal?: AbortSignal
}): Promise<{ inquiries: ReviewerInquiry[]; usedLocalFallback: boolean }> {
  const { meeting, referenceFiles, settings, glossary, onProgress, signal } = params

  if (!meeting.transcript.length) {
    throw new Error('尚未有現場簡報逐字稿。若要在開會前先看書面檔案提問，請點「AI 書面預審」。')
  }

  if (!hasConfiguredAIKey(settings)) {
    const existingTs = new Set((meeting.reviewerInquiries || []).map((r) => r.timestampSec))
    const suspectPattern = /(預計|估計|大概|可能|尚未|還沒有|還沒|經費|預算|分|等級|用地|拆遷|法規|版本|安全|交通量|成效|期程)/
    const baseOrder = (meeting.reviewerInquiries || []).length + 1
    const out: ReviewerInquiry[] = []
    let idx = 0

    for (const t of meeting.transcript) {
      if (existingTs.has(t.timestampSec) || t.text.trim().length < 10) continue
      if (!suspectPattern.test(t.text)) continue
      const clean = applyGlossaryCorrections(t.text.trim(), glossary)
      out.push({
        id: generateId('ri'),
        orderNo: baseOrder + idx,
        timestampSec: t.timestampSec,
        source: 'live-cross-check',
        category: /經費|預算/.test(clean)
          ? '經費效益'
          : /法規|版本/.test(clean)
            ? '法規過舊'
            : /用地|拆遷|尚未|還沒/.test(clean)
              ? '執行風險'
              : '數據矛盾',
        severity: '中',
        pageRef: `簡報時間 ${formatTimecode(t.timestampSec)}`,
        evidenceGap: `簡報口頭提及：「${clean.slice(0, 75)}${clean.length > 75 ? '…' : ''}」— 建議核對書面報告書佐證依據。`,
        questionDraft: `針對簡報單位剛才（${formatTimecode(t.timestampSec)}）提到「${clean.slice(0, 36)}」部分，請問書面報告書的具體佐證數據與後續執行風險控管為何？`,
        formalComment: `請就簡報口頭說明之「${clean.slice(0, 40)}」補充具體量化佐證資料並確認與書面報告書一致。`,
        presenterReply: '',
        status: 'to-ask',
        createdAt: Date.now() + idx,
      })
      idx += 1
      if (idx >= 5) break
    }
    return { inquiries: out, usedLocalFallback: true }
  }

  const transcriptBlock = await fitTranscript(
    settings,
    meeting.transcript.map(
      (t) => `[${formatTimecode(t.timestampSec)} | sec=${t.timestampSec}] ${t.speaker}(${t.role}): ${t.text}`
    ),
    signal
  )

  const existingList = (meeting.reviewerInquiries || [])
    .map((ri) => `#${ri.orderNo} [${ri.category}] (${ri.pageRef}): ${ri.formalComment}`)
    .join('\n')

  const prompt = `你現在是「台灣資深審查委員」的現場審查幕僚。
委員正在聽簡報單位進行現場口頭簡報，同時手邊有對方提送的書面報告書／簡報資料。
請你**交叉比對「現場口頭報告逐字稿」與「書面附件／參考資料」**，幫委員即時抓出值得現場追問的疑點！

【審查案件】${meeting.title}（${meeting.meetingType}）
【已建立的審查意見（請勿重複提出相同疑點）】
${existingList || '（尚無）'}
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(withoutAttached(meeting.referenceDocs, settings), transcriptBlock)}
【現場簡報逐字稿】
${transcriptBlock}

請重點抓取以下 4 類高品質現場提問（3～6 條最犀利、最關鍵即可）：
1. **言書不一致（數據矛盾）**：口頭講的數據、進度、結論，與書面 PDF／參考資料記載不同。
2. **輕描淡寫或迴避的執行風險**：例如口頭說「原則可行」「預計協調」，卻沒說明用地取得、經費來源、維管單位或期程瓶頸。
3. **法規標準與架構漏失**：口頭報告未交代上位計畫銜接、法規更新或量化效益。
4. **追問驗證**：針對剛才現場報告關鍵論點提出具體追問。

請嚴格回傳 JSON：
{
  "inquiries": [
    {
      "timestampSec": 對應逐字稿秒數整數,
      "category": "數據矛盾|法規過舊|架構缺漏|執行風險|經費效益|設計合理性|一般疑問",
      "severity": "高|中|低",
      "pageRef": "對應書面頁碼或簡報章節（若無書面則標示簡報主題）",
      "evidenceGap": "明確對照『口頭說法 vs. 書面記載／疑點依據』",
      "questionDraft": "輪到委員發言時可直接照唸的提問發言稿（禮貌、犀利、有條理，2-4句）",
      "formalComment": "適合填入正式「委員審查意見單」的精煉書面意見"
    }
  ]
}`

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim()
    const model = settings.geminiModel || DEFAULT_GEMINI_MODEL
    const { parts } = await prepareReferencePartsForGemini(apiKey, referenceFiles, onProgress, signal)
    onProgress?.('AI 正在交叉比對現場口頭報告與書面 PDF 資料...', 72)
    const res = await postGeminiGenerateContent(
      apiKey,
      model,
      {
        contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
        generationConfig: {
          temperature: 0.25,
          responseMimeType: 'application/json',
        },
      },
      'Gemini 現場交叉比對失敗',
      { signal }
    )
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    const parsed = safeParseJson<ReviewerAIResponse>(rawText)
    const startOrder = (meeting.reviewerInquiries || []).length + 1
    const now = Date.now()
    return {
      inquiries: (parsed.inquiries || []).map((item, idx) => ({
        id: generateId('ri'),
        orderNo: startOrder + idx,
        timestampSec: Math.max(0, Math.round(item.timestampSec || 0)),
        source: 'live-cross-check',
        category: normalizeReviewerCategory(item.category),
        severity: normalizeSeverity(item.severity),
        pageRef: item.pageRef || '',
        evidenceGap: applyGlossaryCorrections(item.evidenceGap || '', glossary),
        questionDraft: applyGlossaryCorrections(item.questionDraft || '', glossary),
        formalComment: applyGlossaryCorrections(item.formalComment || '', glossary),
        presenterReply: '',
        status: 'to-ask',
        createdAt: now + idx,
      })),
      usedLocalFallback: false,
    }
  } else {
    const raw = await callOpenAICompatibleText(settings, prompt, true, signal)
    const parsed = safeParseJson<ReviewerAIResponse>(raw)
    const startOrder = (meeting.reviewerInquiries || []).length + 1
    const now = Date.now()
    return {
      inquiries: (parsed.inquiries || []).map((item, idx) => ({
        id: generateId('ri'),
        orderNo: startOrder + idx,
        timestampSec: Math.max(0, Math.round(item.timestampSec || 0)),
        source: 'live-cross-check',
        category: normalizeReviewerCategory(item.category),
        severity: normalizeSeverity(item.severity),
        pageRef: item.pageRef || '',
        evidenceGap: applyGlossaryCorrections(item.evidenceGap || '', glossary),
        questionDraft: applyGlossaryCorrections(item.questionDraft || '', glossary),
        formalComment: applyGlossaryCorrections(item.formalComment || '', glossary),
        presenterReply: '',
        status: 'to-ask',
        createdAt: now + idx,
      })),
      usedLocalFallback: false,
    }
  }
}

export async function polishReviewerInquiry(params: {
  inquiry: ReviewerInquiry
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
}): Promise<{ questionDraft: string; formalComment: string; usedLocalFallback: boolean }> {
  const { inquiry, meeting, settings, glossary } = params

  if (!hasConfiguredAIKey(settings)) {
    const pagePart = inquiry.pageRef ? `針對「${inquiry.pageRef}」，` : ''
    const base = inquiry.evidenceGap || inquiry.questionDraft || '本項內容'
    return {
      questionDraft: `第 ${inquiry.orderNo} 點，${pagePart}請簡報單位進一步說明：${base}，後續預計如何修正與佐證？`,
      formalComment: `${pagePart}請針對「${base.slice(0, 60)}」詳加檢核並補充量化說明與修正佐證。`,
      usedLocalFallback: true,
    }
  }

  const prompt = `你是台灣資深公部門審查委員的專業撰稿幕僚。請把委員隨手記下的疑問重點，潤飾成：
1. questionDraft：適合委員在審查會議上直接口頭提問的發言稿（語氣專業、犀利卻有建設性，點出關鍵要害，2-4 句）。
2. formalComment：適合填入正式「委員審查意見單」的精煉書面意見（1-3 句）。

【審查案件】${meeting.title}
【分類／風險】${inquiry.category}（風險：${inquiry.severity}）
【頁碼／章節】${inquiry.pageRef || '未指定'}
【書面／口頭依據與疑點】${inquiry.evidenceGap || '無'}
【委員原始筆記】${inquiry.questionDraft || inquiry.formalComment || '無'}
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs, `${inquiry.pageRef} ${inquiry.evidenceGap} ${inquiry.questionDraft} ${inquiry.formalComment}`)}

請僅回傳 JSON：
{
  "questionDraft": "...",
  "formalComment": "..."
}`

  const raw = await callLLMText(settings, prompt, true)
  const parsed = safeParseJson<{ questionDraft?: string; formalComment?: string }>(raw)
  return {
    questionDraft: parsed.questionDraft || inquiry.questionDraft,
    formalComment: parsed.formalComment || inquiry.formalComment,
    usedLocalFallback: false,
  }
}

const CASE_BATCH = 30

/** Checks whether this meeting dealt with opinions left open by earlier reviews. Suggests only; closes nothing. */
export async function compareCaseItems(params: {
  items: CaseItem[]
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
}): Promise<Map<string, Omit<CaseFollowUp, 'meetingId'>>> {
  const { items, meeting, settings, glossary } = params
  const transcript = await fitTranscript(
    settings,
    meeting.transcript.map((t) => `[${formatTimecode(t.timestampSec)}] ${t.speaker}(${t.role}): ${t.text}`)
  )
  const valid: FollowUpResult[] = ['已回應', '部分回應', '未提及']
  const results = new Map<string, Omit<CaseFollowUp, 'meetingId'>>()

  for (let at = 0; at < items.length; at += CASE_BATCH) {
    const batch = items.slice(at, at + CASE_BATCH)
    const list = batch
      .map((i, n) => `${n + 1}. 【${i.dateStr} ${i.speaker}】意見：${i.opinion}\n   上次回應：${i.response || '（未記錄）'}`)
      .join('\n')
    const raw = await callLLMText(
      settings,
      `你是台灣公部門審查案件的追蹤秘書。以下是同一案件「先前審查尚未結案的意見」，請逐項檢查本次會議「${meeting.title}」是否已經處理。
判斷標準：
- 已回應：本次會議或書面資料明確說明如何修正或回覆，而且涵蓋意見的全部要求。
- 部分回應：有提到，但只處理一部分、只承諾會後補充，或委員仍有疑義。
- 未提及：找不到相關內容。不確定時一律選「未提及」或「部分回應」，不可推測為已回應。
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs, list)}
【先前審查意見】
${list}

【本次會議逐字稿】
${transcript}

每一項都要回覆。請嚴格回傳 JSON：
{"results":[{"no":1,"result":"已回應|部分回應|未提及","quote":"本次逐字稿中的原話，一字不改抄錄 10～40 字，沒有就填空字串","note":"一句話說明本次如何處理；依據書面資料時註明檔名與頁碼"}]}`
    )
    const { value } = parseModelJson<{ results?: Array<{ no?: number; result?: string; quote?: string; note?: string }> }>(raw)
    for (const found of value.results || []) {
      const item = batch[Math.round(Number(found?.no)) - 1]
      if (!item || !valid.includes(found.result as FollowUpResult)) continue
      results.set(item.id, { result: found.result as FollowUpResult, quote: found.quote || '', note: found.note || '' })
    }
  }
  if (!results.size) throw new Error('AI 沒有回傳可用的比對結果，請再試一次')
  return results
}

const MAX_COMPARED_SPEAKERS = 14
const CLIPS_PER_SPEAKER = 2
const CLIP_SEC = 8

/** Long recordings are transcribed in pieces, so one person can end up with several names. Suggests which to join. */
export async function suggestSpeakerMerges(params: {
  meeting: Meeting
  audioSegments: AudioSegmentRecord[]
  settings: AISettings
  onProgress?: (stage: string) => void
}): Promise<{ merges: SpeakerMerge[]; usedVoice: boolean }> {
  const { meeting, audioSegments, settings, onProgress } = params
  const lines = new Map<string, Array<{ sec: number; length: number; text: string; role: SpeakerRole }>>()
  meeting.transcript.forEach((t, i) => {
    if (t.source === 'manual' || !t.speaker.trim()) return
    const next = meeting.transcript.slice(i + 1).find((n) => n.timestampSec > t.timestampSec)
    const length = Math.min(CLIP_SEC, next ? next.timestampSec - t.timestampSec : CLIP_SEC)
    const list = lines.get(t.speaker.trim()) || []
    list.push({ sec: t.timestampSec, length, text: t.text, role: t.role })
    lines.set(t.speaker.trim(), list)
  })
  const speakers = [...lines.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, MAX_COMPARED_SPEAKERS)
  if (speakers.length < 2) return { merges: [], usedVoice: false }

  const clips: Array<{ speaker: string; blob: Blob }> = []
  if (settings.provider === 'gemini') {
    const wanted = speakers.flatMap(([speaker, list]) =>
      [...list]
        .filter((l) => l.length >= 3)
        .sort((a, b) => b.length - a.length || b.text.length - a.text.length)
        .slice(0, CLIPS_PER_SPEAKER)
        .map((l) => ({ speaker, sec: l.sec, length: l.length }))
    )
    for (const segment of audioSegments) {
      const inside = wanted.filter((w) => w.sec >= segment.offsetSec && w.sec < segment.offsetSec + segment.durationSec)
      if (!inside.length || segment.blob.size > MAX_SPLIT_BYTES) continue
      onProgress?.('擷取每位發言人的聲音片段...')
      const cut = await extractClips(
        segment.blob,
        inside.map((w) => ({ startSec: w.sec - segment.offsetSec, lengthSec: w.length }))
      )
      cut?.forEach((blob, i) => blob && clips.push({ speaker: inside[i].speaker, blob }))
      for (const w of inside) wanted.splice(wanted.indexOf(w), 1)
    }
  }

  onProgress?.('AI 正在比對發言人...')
  const samples = speakers
    .map(([name, list]) => `■ ${name}（${list[0].role}，${list.length} 段）\n${list
      .slice()
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, 4)
      .map((l) => `  [${formatTimecode(l.sec)}] ${l.text.slice(0, 120)}`)
      .join('\n')}`)
    .join('\n')
  const prompt = `會議錄音是分段轉譯的，同一個人可能被標成不同名稱。請找出下列名稱中「其實是同一人」的組合。
${clips.length ? '前面附上了各發言人的聲音片段，請以音色、性別、語速為主要依據，文字內容為輔。片段開頭或結尾可能混入別人的聲音。' : '沒有聲音可以比對，只能依角色、職責、用語與前後文判斷，請更保守。'}
- 只有很確定時才列出，不確定就不要列。不同人被併在一起比沒合併更嚴重。
- to 必須是其中一個現有名稱，優先使用與會名單上的姓名，其次是出現最多次的名稱。
${buildParticipantsPrompt(meeting.participants, meeting.expectedParticipantCount)}
【各發言人的發言】
${samples}

請嚴格回傳 JSON：{"merges":[{"from":["要改掉的名稱"],"to":"保留的名稱","reason":"一句話說明依據"}]}`

  let raw: string
  if (clips.length) {
    const parts: Array<Record<string, unknown>> = []
    for (const clip of clips) {
      parts.push({ text: `以下是「${clip.speaker}」的聲音片段：` })
      parts.push({ inlineData: { mimeType: 'audio/wav', data: await blobToBase64(clip.blob) } })
    }
    const res = await postGeminiGenerateContent(
      settings.geminiApiKey.trim(),
      settings.geminiModel || DEFAULT_GEMINI_MODEL,
      {
        contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
      },
      '比對發言人'
    )
    const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
    raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  } else raw = await callLLMText(settings, prompt)

  const names = new Set(speakers.map(([name]) => name))
  const taken = new Set<string>()
  const merges: SpeakerMerge[] = []
  for (const m of parseModelJson<{ merges?: SpeakerMerge[] }>(raw).value.merges || []) {
    // Each name may be moved once, and never onto a name that is itself being moved
    if (!names.has(m?.to) || taken.has(m.to)) continue
    const from = (m.from || []).filter((n) => names.has(n) && n !== m.to && !taken.has(n) && !merges.some((x) => x.to === n))
    if (!from.length) continue
    from.forEach((n) => taken.add(n))
    merges.push({ from, to: m.to, reason: m.reason || '' })
  }
  return { merges, usedVoice: clips.length > 0 }
}
