import type { GlossaryTerm } from '../types/meeting'
import { formatTimecode } from '../utils/format'
import { splitAudio } from '../utils/audioSplit'
import { combineSignals, createUserAbortError, isAbortError, sleepAbortable } from './geminiClient'

const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe'
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_KEYWORDS = 100
const PARALLEL_REQUESTS = 3
const TRANSCRIBE_TIMEOUT_MS = 180_000

export interface TimedText {
  timestampSec: number
  text: string
}

export function isOfficialOpenAI(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === 'api.openai.com'
  } catch {
    return false
  }
}

interface Piece {
  startSec: number
  blob: Blob
  name: string
}

/**
 * gpt-transcribe returns plain text without timestamps and takes at most 25 MB,
 * so the recording is cut at pauses into short pieces whose start times are known.
 */
async function splitRecording(file: Blob, fileName: string): Promise<Piece[]> {
  const pieces = await splitAudio(file)
  if (pieces) return pieces.map((p, i) => ({ startSec: p.startSec, blob: p.blob, name: `part-${i + 1}.wav` }))
  // Not decodable here; the original file may still be accepted as is
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('此瀏覽器無法分割這個音檔，而 OpenAI 單檔上限為 25 MB。請轉存為較小的 m4a／mp3，或改用 Gemini。')
  }
  return [{ startSec: 0, blob: file, name: fileName }]
}

async function postTranscription(
  baseUrl: string,
  apiKey: string,
  form: FormData,
  signal?: AbortSignal
): Promise<Response> {
  if (signal?.aborted) throw createUserAbortError()
  let res: Response
  try {
    res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      body: form,
      signal: combineSignals(TRANSCRIBE_TIMEOUT_MS, signal),
    })
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) throw createUserAbortError()
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      throw new Error('語音轉譯逾時，請稍後重試或改用較短片段')
    }
    throw err
  }
  if (!res.ok) {
    const errText = await res.text()
    throw new Error(`語音轉譯失敗 (${res.status})：${errText.slice(0, 240)}`)
  }
  return res
}

export async function transcribeWithOpenAI(params: {
  baseUrl: string
  apiKey: string
  file: Blob
  fileName: string
  meetingTitle: string
  glossary: GlossaryTerm[]
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}): Promise<{ lines: TimedText[]; warnings: string[] }> {
  const { baseUrl, apiKey, file, fileName, meetingTitle, glossary, onProgress, signal } = params

  // Self-hosted servers follow the original Whisper interface, including timestamps
  if (!isOfficialOpenAI(baseUrl)) {
    const form = new FormData()
    form.append('file', file, fileName)
    form.append('model', 'whisper-1')
    form.append('language', 'zh')
    form.append('response_format', 'verbose_json')
    const data = (await (await postTranscription(baseUrl, apiKey, form, signal)).json()) as {
      text?: string
      segments?: Array<{ start: number; text: string }>
    }
    const lines = data.segments?.length
      ? data.segments.map((s) => ({ timestampSec: s.start, text: s.text.trim() }))
      : [{ timestampSec: 0, text: (data.text || '').trim() }]
    return { lines: lines.filter((l) => l.text), warnings: [] }
  }

  // One invalid keyword makes the API reject the whole request
  const keywords = [...new Set(glossary.map((g) => g.term.replace(/[<>\r\n]/g, ' ').trim()))]
    .filter(Boolean)
    .slice(0, MAX_KEYWORDS)
  const pieces = await splitRecording(file, fileName)
  const results: Array<string | null> = pieces.map(() => null)
  let done = 0

  const transcribePiece = async (index: number) => {
    const form = new FormData()
    form.append('file', pieces[index].blob, pieces[index].name)
    form.append('model', OPENAI_TRANSCRIBE_MODEL)
    form.append('prompt', `台灣的會議錄音，使用繁體中文。會議名稱：${meetingTitle.slice(0, 100)}`)
    form.append('languages[]', 'zh')
    form.append('languages[]', 'en')
    for (const keyword of keywords) form.append('keywords[]', keyword)
    const data = (await (await postTranscription(baseUrl, apiKey, form, signal)).json()) as { text?: string }
    results[index] = (data.text || '').trim()
    done += 1
    onProgress?.(done, pieces.length)
  }

  // A wrong key or model should fail once, not once per piece
  await transcribePiece(0)
  let next = 1
  const worker = async () => {
    while (next < pieces.length) {
      if (signal?.aborted) throw createUserAbortError()
      const index = next
      next += 1
      try {
        await transcribePiece(index)
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw createUserAbortError()
        await sleepAbortable(5000, signal)
        await transcribePiece(index).catch((retryErr) => {
          if (signal?.aborted || isAbortError(retryErr)) throw createUserAbortError()
        })
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, worker))

  const missing = pieces.filter((_, i) => results[i] === null).map((p) => formatTimecode(p.startSec))
  return {
    lines: pieces
      .map((p, i) => ({ timestampSec: p.startSec, text: results[i] || '' }))
      .filter((l) => l.text),
    warnings: missing.length ? [`有 ${missing.length} 小段轉譯失敗，起始時間：${missing.join('、')}`] : [],
  }
}
