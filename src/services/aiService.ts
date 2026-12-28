import type {
  AISettings,
  ActionItem,
  CommitteeQuestion,
  GlossaryTerm,
  Meeting,
  MeetingSummary,
  Participant,
  QuestionCategory,
  ReferenceDoc,
  SpeakerRole,
  TranscriptEntry,
} from '../types/meeting'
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
    const noteText = g.note ? ` — ${g.note}` : ''
    return `- ${g.term}${aliasText}${noteText}`
  })
  return `\n【本專案專業術語詞庫（請務必優先採用正確專有名詞）】\n${lines.join('\n')}\n`
}

function buildReferencePrompt(refs: ReferenceDoc[]): string {
  if (!refs.length) return ''
  const blocks = refs.map((r, i) => `### 參考資料 ${i + 1}：${r.title}\n${r.content.slice(0, 6000)}`)
  return `\n【事前上傳之簡報／計畫書參考資料】\n${blocks.join('\n\n')}\n`
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim()
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch) return fenceMatch[1].trim()
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }
  return trimmed
}

function safeParseJson<T>(raw: string): T {
  const cleaned = stripJsonFences(raw)
  return JSON.parse(cleaned) as T
}

export function hasConfiguredAIKey(settings: AISettings): boolean {
  if (settings.provider === 'gemini') return Boolean(settings.geminiApiKey.trim())
  return Boolean(settings.openaiApiKey.trim() || settings.openaiBaseUrl.includes('localhost'))
}

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite'
const GEMINI_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-helium',
]

async function postGeminiGenerateContent(
  apiKey: string,
  preferredModel: string,
  payload: Record<string, unknown>,
  label: string
): Promise<Response> {
  const candidates = Array.from(
    new Set([preferredModel || DEFAULT_GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS])
  )
  let lastRes: Response | null = null
  let lastErrText = ''

  for (const model of candidates) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
      }
    )

    if (res.ok) return res
    lastRes = res
    lastErrText = await res.text()
    // Only auto-fallback if model is retired / not found (404)
    if (res.status !== 404) break
  }

  const status = lastRes?.status ?? 0
  const waitHint =
    status === 401
      ? '（提示：若是剛建立的 AQ. 新金鑰，Google 約需 1 分鐘啟用，請稍候再重試）'
      : ''
  throw new Error(`${label} (${status})${waitHint}：${lastErrText.slice(0, 260)}`)
}

export async function fetchAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const trimmed = apiKey.trim()
  if (!trimmed) throw new Error('請先填入 Gemini API Key')
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
    headers: { 'x-goog-api-key': trimmed },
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
  jsonMode = true
): Promise<string> {
  const apiKey = settings.geminiApiKey.trim()
  if (!apiKey) throw new Error('尚未設定 Gemini API Key，請先至「設定與詞庫」填入。')
  const model = settings.geminiModel || DEFAULT_GEMINI_MODEL

  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  }

  const res = await postGeminiGenerateContent(apiKey, model, body, 'Gemini API 呼叫失敗')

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
  jsonMode = true
): Promise<string> {
  const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
  const apiKey = settings.openaiApiKey.trim()
  const model = settings.openaiModel || 'gpt-4o-mini'

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  const body: Record<string, unknown> = {
    model,
    temperature: 0.2,
    messages: [
      {
        role: 'system',
        content: '你是台灣資深工程顧問與公部門審查會議秘書，精通繁體中文（台灣用語）與審查意見回覆。',
      },
      { role: 'user', content: prompt },
    ],
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })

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

async function callLLMText(settings: AISettings, prompt: string, jsonMode = true): Promise<string> {
  if (settings.provider === 'gemini') {
    return callGeminiText(settings, prompt, jsonMode)
  }
  return callOpenAICompatibleText(settings, prompt, jsonMode)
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

async function uploadToGeminiFilesAPI(
  apiKey: string,
  file: Blob,
  mimeType: string,
  displayName: string,
  onProgress?: AudioProgressCallback
): Promise<{ uri: string; name: string }> {
  onProgress?.('建立大型音檔上傳通道（支援最高 2GB）...', 15)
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

  onProgress?.('正在上傳完整音檔至 Gemini 進行長時數分析...', 38)
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
      'Content-Type': mimeType,
    },
    body: file,
  })

  if (!uploadRes.ok) {
    const errText = await uploadRes.text()
    throw new Error(`上傳音檔失敗 (${uploadRes.status})：${errText.slice(0, 200)}`)
  }

  const uploadJson = (await uploadRes.json()) as {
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
  while (state === 'PROCESSING' && attempts < 45) {
    onProgress?.('雲端 AI 正在解碼音訊軌...', Math.min(62, 45 + attempts))
    await new Promise((r) => setTimeout(r, 2000))
    const statusRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${fileName}`,
      { headers: { 'x-goog-api-key': apiKey } }
    )
    if (statusRes.ok) {
      const statusData = (await statusRes.json()) as { state?: string }
      state = statusData.state || 'ACTIVE'
    }
    attempts += 1
  }

  if (state === 'FAILED') {
    throw new Error('音檔雲端解碼失敗，請確認檔案未損毀或轉存為 m4a / mp3 / wav 後再試。')
  }

  return { uri: fileUri, name: fileName }
}

interface AudioAnalysisPayload {
  transcript: Array<{
    timestampSec: number
    speaker: string
    role: SpeakerRole
    text: string
  }>
  questions: Array<{
    timestampSec: number
    speaker: string
    category: QuestionCategory
    pageRef: string
    regulationRef: string
    questionText: string
    teamHint: string
    spokenReplyDraft: string
    formalResponse: string
  }>
  executiveSummary?: string
  keyDecisions?: string[]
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

export async function transcribeAndAnalyzeAudioFile(params: {
  file: Blob
  fileName: string
  offsetSec?: number
  settings: AISettings
  glossary: GlossaryTerm[]
  referenceDocs: ReferenceDoc[]
  meetingTitle: string
  participants?: Participant[]
  expectedParticipantCount?: number
  onProgress?: AudioProgressCallback
}): Promise<{
  transcript: TranscriptEntry[]
  questions: CommitteeQuestion[]
  summaryPatch?: Partial<MeetingSummary>
}> {
  const {
    file,
    fileName,
    offsetSec = 0,
    settings,
    glossary,
    referenceDocs,
    meetingTitle,
    participants,
    expectedParticipantCount,
    onProgress,
  } = params
  const mimeType = resolveAudioMimeType(file, fileName)

  const analysisPrompt = `你是台灣資深公共工程／交通／城鄉規劃顧問的審查會議秘書。
請仔細聆聽這段會議錄音（會議名稱：「${meetingTitle}」），辨識不同人聲並輸出結構化 JSON（使用繁體中文台灣用語）。

特別注意台灣審查會議的雙層收音特徵：
1. 請將「正式委員／長官發言」與「麥克風旁我方團隊低聲討論的旁白」明確區分（role 標記為「團隊旁白」）。
2. 委員常連續條列第 1、2、3... 點並提到具體頁碼（如計畫書第 9 頁、目錄第三大項）、評估表分數、或法規民國年份（如 114 年版、113 年 1 月版），請務必逐條拆解為獨立的 questions 項目，絕不可合併漏掉！
3. 如果旁邊有「團隊旁白」線索（例如「這版已更新」「前陣子改過了」），請填入對應問題的 teamHint，並在 spokenReplyDraft 巧妙結合參考資料與旁白線索，寫出禮貌、精準、可直接於審查會現場口頭朗讀的回覆草稿。
${buildParticipantsPrompt(participants, expectedParticipantCount)}${buildGlossaryPrompt(glossary)}${buildReferencePrompt(referenceDocs)}
請嚴格回傳以下 JSON 格式（不要包含任何多餘說明文字）：
{
  "transcript": [
    { "timestampSec": 0, "speaker": "審查委員 A", "role": "審查委員", "text": "逐字稿內容..." }
  ],
  "questions": [
    {
      "timestampSec": 120,
      "speaker": "審查委員 A",
      "category": "數據核對|法規更新|章節缺漏|評分修正|經費期程|政策方向|現場協調|一般意見",
      "pageRef": "對應頁碼或章節（無則空字串）",
      "regulationRef": "法規名稱與年份（無則空字串）",
      "questionText": "精準具體的委員審查意見或提問",
      "teamHint": "團隊旁白線索（無則空字串）",
      "spokenReplyDraft": "適合現場口頭回覆的完整說帖（禮貌、有條理、2-4 句）",
      "formalResponse": "適合填入公部門審查意見回覆對照表的正式辦理情形（以『遵照辦理。...』或『敬悉。...』開頭）"
    }
  ],
  "executiveSummary": "200字內的會議重點摘要",
  "keyDecisions": ["決議事項1", "決議事項2"],
  "policyHighlights": ["政策方向或跨單位協調重點"],
  "actionItems": [
    { "horizon": "立即辦理|短期|中期|長期", "task": "具體待辦工作", "owner": "負責組別", "dueDate": "建議期程" }
  ]
}`

  if (settings.provider === 'gemini') {
    const apiKey = settings.geminiApiKey.trim()
    if (!apiKey) throw new Error('尚未設定 Gemini API Key，請先至「設定與詞庫」填入。')
    const model = settings.geminiModel || DEFAULT_GEMINI_MODEL

    let audioPart: Record<string, unknown>
    let uploadedFileName: string | null = null

    // Use inline base64 for <= 12 MB, resumable Gemini Files API for larger recordings
    if (file.size <= 12 * 1024 * 1024) {
      onProgress?.('編碼音訊檔案...', 25)
      const base64 = await blobToBase64(file)
      audioPart = { inlineData: { mimeType, data: base64 } }
    } else {
      const uploaded = await uploadToGeminiFilesAPI(apiKey, file, mimeType, fileName, onProgress)
      uploadedFileName = uploaded.name
      audioPart = { fileData: { mimeType, fileUri: uploaded.uri } }
    }

    try {
      onProgress?.('AI 正在轉譯逐字稿、辨識委員意見與生成回覆草稿...', 70)
      const res = await postGeminiGenerateContent(
        apiKey,
        model,
        {
          contents: [{ role: 'user', parts: [audioPart, { text: analysisPrompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        },
        'Gemini 音訊轉譯失敗'
      )

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
      }
      const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
      onProgress?.('整理結構化會議紀錄與對照表...', 92)
      const parsed = safeParseJson<AudioAnalysisPayload>(rawText)

      return mapPayloadToRecords(parsed, offsetSec, glossary)
    } finally {
      // Best-effort cleanup of temporary uploaded file on Gemini
      if (uploadedFileName) {
        fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedFileName}`, {
          method: 'DELETE',
          headers: { 'x-goog-api-key': apiKey },
        }).catch(() => {})
      }
    }
  } else {
    // OpenAI-compatible path: Whisper transcription -> LLM extraction
    const baseUrl = (settings.openaiBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '')
    const apiKey = settings.openaiApiKey.trim()
    onProgress?.('上傳音檔至 Whisper 語音辨識引擎...', 30)

    const formData = new FormData()
    formData.append('file', file, fileName)
    formData.append('model', 'whisper-1')
    formData.append('language', 'zh')
    formData.append('response_format', 'verbose_json')

    const headers: Record<string, string> = {}
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`

    const whisperRes = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers,
      body: formData,
    })

    if (!whisperRes.ok) {
      const errText = await whisperRes.text()
      throw new Error(`Whisper 轉譯失敗 (${whisperRes.status})：${errText.slice(0, 240)}`)
    }

    const whisperData = (await whisperRes.json()) as {
      text?: string
      segments?: Array<{ start: number; text: string }>
    }

    const rawTranscriptLines = (whisperData.segments || []).length
      ? whisperData.segments!.map((s) => `[${formatTimecode(s.start)}] ${s.text.trim()}`).join('\n')
      : whisperData.text || ''

    onProgress?.('正在透過 AI 精修逐字稿與抽取委員提問...', 70)
    const rawJson = await callOpenAICompatibleText(
      settings,
      `${analysisPrompt}\n\n【原始語音辨識內容如下】\n${rawTranscriptLines}`,
      true
    )
    onProgress?.('整理結構化會議紀錄與對照表...', 92)
    const parsed = safeParseJson<AudioAnalysisPayload>(rawJson)
    return mapPayloadToRecords(parsed, offsetSec, glossary)
  }
}

function mapPayloadToRecords(
  parsed: AudioAnalysisPayload,
  offsetSec: number,
  glossary: GlossaryTerm[]
): {
  transcript: TranscriptEntry[]
  questions: CommitteeQuestion[]
  summaryPatch?: Partial<MeetingSummary>
} {
  const now = Date.now()
  const transcript: TranscriptEntry[] = (parsed.transcript || []).map((t) => ({
    id: generateId('tr'),
    timestampSec: Math.max(0, Math.round((t.timestampSec || 0) + offsetSec)),
    speaker: t.speaker || '發言人',
    role: normalizeRole(t.role),
    text: applyGlossaryCorrections(t.text || '', glossary),
    source: 'ai-audio',
    isRefined: true,
  }))

  const questions: CommitteeQuestion[] = (parsed.questions || []).map((q, idx) => ({
    id: generateId('q'),
    orderNo: idx + 1,
    timestampSec: Math.max(0, Math.round((q.timestampSec || 0) + offsetSec)),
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
  }))

  const summaryPatch: Partial<MeetingSummary> = {}
  if (parsed.executiveSummary) summaryPatch.executiveSummary = parsed.executiveSummary
  if (parsed.keyDecisions?.length) summaryPatch.keyDecisions = parsed.keyDecisions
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

  return { transcript, questions, summaryPatch }
}

/**
 * Extract committee questions from live transcript (AI mode or smart local fallback).
 */
export async function extractQuestionsFromLiveTranscript(params: {
  meeting: Meeting
  settings: AISettings
  glossary: GlossaryTerm[]
}): Promise<{
  refinedEntries?: Array<{ id: string; text: string; role: SpeakerRole; speaker: string }>
  newQuestions: CommitteeQuestion[]
  usedLocalFallback: boolean
}> {
  const { meeting, settings, glossary } = params
  if (!meeting.transcript.length) {
    return { newQuestions: [], usedLocalFallback: true }
  }

  if (!hasConfiguredAIKey(settings)) {
    return {
      newQuestions: extractQuestionsLocally(meeting, glossary),
      usedLocalFallback: true,
    }
  }

  const transcriptBlock = meeting.transcript
    .map((t) => `{"id":"${t.id}","time":"${formatTimecode(t.timestampSec)}","sec":${t.timestampSec},"speaker":"${t.speaker}","role":"${t.role}","text":${JSON.stringify(t.text)}}`)
    .join('\n')

  const existingSummary = meeting.questions
    .map((q) => `#${q.orderNo} (${q.speaker}): ${q.questionText}`)
    .join('\n')

  const prompt = `你是台灣工程顧問審查會議即時助理。以下是剛透過瀏覽器語音辨識產生的現場逐字稿（可能有些錯字或未標點）。
請完成兩件事：
1. 根據專業術語詞庫修正錯字、加上正確標點，並判斷哪些屬於「審查委員／主席長官」正式意見，哪些屬於「團隊旁白」。
2. 擷取尚未列在「已追蹤提問」中的新委員／長官提問與審查意見（若有第1點、第2點...請逐條拆開），同時產出適合現場立刻口頭回覆的 spokenReplyDraft 與公部門對照表 formalResponse。

【會議名稱】${meeting.title}
【目前已追蹤的提問（請勿重複抽取相同問題）】
${existingSummary || '（尚無）'}
${buildParticipantsPrompt(meeting.participants, meeting.expectedParticipantCount)}${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs)}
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
      "teamHint": "團隊旁白線索（若無留空）",
      "spokenReplyDraft": "現場可直接朗讀的口頭回覆要點",
      "formalResponse": "公部門審查意見回覆對照表文字"
    }
  ]
}`

  const raw = await callLLMText(settings, prompt, true)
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

  const recentContext = meeting.transcript
    .slice(-12)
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
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs)}
【近期會議對話脈絡】
${recentContext || '（無）'}

請僅回傳 JSON：
{
  "spokenReplyDraft": "...",
  "formalResponse": "..."
}`

  const raw = await callLLMText(settings, prompt, true)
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
}): Promise<{ summary: MeetingSummary; usedLocalFallback: boolean }> {
  const { meeting, settings, glossary } = params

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

  const transcriptBlock = meeting.transcript
    .map((t) => `[${formatTimecode(t.timestampSec)}] ${t.speaker}(${t.role}): ${t.text}`)
    .join('\n')

  const questionsBlock = meeting.questions
    .map(
      (q) =>
        `#${q.orderNo} [${q.category}] ${q.speaker} (${q.pageRef || '無頁碼'}): ${q.questionText} | 辦理情形：${q.formalResponse || '尚待補齊'}`
    )
    .join('\n')

  const prompt = `你是台灣資深工程顧問與公部門審查會議秘書，請將以下會議資料統整為正式的會議紀錄摘要（繁體中文台灣用語）。
請務必將後續推動與修正事項依「立即辦理／短期／中期／長期」分類清楚。

【會議名稱】${meeting.title}（${meeting.meetingType}，日期：${meeting.dateStr}）
${buildGlossaryPrompt(glossary)}${buildReferencePrompt(meeting.referenceDocs)}
【已彙整委員意見】
${questionsBlock || '（尚無）'}

【會議逐字稿】
${transcriptBlock.slice(0, 24000) || '（尚無）'}

請嚴格回傳 JSON：
{
  "executiveSummary": "150-250字精煉高階會議摘要",
  "keyDecisions": ["重要決議與共識1", "重要決議與共識2"],
  "policyHighlights": ["政策方向、法令依據或中央地方協調重點"],
  "actionItems": [
    { "horizon": "立即辦理|短期|中期|長期", "task": "具體可執行工作項目", "owner": "負責組別/角色", "dueDate": "建議完成期程" }
  ]
}`

  const raw = await callLLMText(settings, prompt, true)
  const parsed = safeParseJson<{
    executiveSummary?: string
    keyDecisions?: string[]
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
      keyDecisions: parsed.keyDecisions || [],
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
