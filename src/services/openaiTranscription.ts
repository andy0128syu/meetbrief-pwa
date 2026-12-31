import type { GlossaryTerm } from '../types/meeting'
import { formatTimecode } from '../utils/format'
import { PCM_RATE, createAudioWindower, encodeWav } from '../utils/pcm'

const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe'
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_KEYWORDS = 100
const PARALLEL_REQUESTS = 3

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
  if (typeof OfflineAudioContext !== 'undefined') {
    try {
      const audio = await new OfflineAudioContext(1, 1, PCM_RATE).decodeAudioData(await file.arrayBuffer())
      const channel = audio.getChannelData(0)
      const pieces: Piece[] = []
      const windower = createAudioWindower((w) =>
        pieces.push({ startSec: w.startSec, blob: encodeWav([w.samples]), name: `part-${pieces.length + 1}.wav` })
      )
      for (let at = 0; at < channel.length; at += PCM_RATE) {
        const second = channel.subarray(at, at + PCM_RATE)
        const samples = Int16Array.from(second, (v) => Math.max(-1, Math.min(1, v)) * 32767)
        windower.push(samples, (at + second.length) / PCM_RATE)
      }
      windower.flush(channel.length / PCM_RATE)
      if (pieces.length) return pieces
    } catch {
      // Not decodable here; the original file may still be accepted as is
    }
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('此瀏覽器無法分割這個音檔，而 OpenAI 單檔上限為 25 MB。請轉存為較小的 m4a／mp3，或改用 Gemini。')
  }
  return [{ startSec: 0, blob: file, name: fileName }]
}

async function postTranscription(baseUrl: string, apiKey: string, form: FormData): Promise<Response> {
  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: form,
  })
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
}): Promise<{ lines: TimedText[]; warnings: string[] }> {
  const { baseUrl, apiKey, file, fileName, meetingTitle, glossary, onProgress } = params

  // Self-hosted servers follow the original Whisper interface, including timestamps
  if (!isOfficialOpenAI(baseUrl)) {
    const form = new FormData()
    form.append('file', file, fileName)
    form.append('model', 'whisper-1')
    form.append('language', 'zh')
    form.append('response_format', 'verbose_json')
    const data = (await (await postTranscription(baseUrl, apiKey, form)).json()) as {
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
    const data = (await (await postTranscription(baseUrl, apiKey, form)).json()) as { text?: string }
    results[index] = (data.text || '').trim()
    done += 1
    onProgress?.(done, pieces.length)
  }

  // A wrong key or model should fail once, not once per piece
  await transcribePiece(0)
  let next = 1
  const worker = async () => {
    while (next < pieces.length) {
      const index = next
      next += 1
      try {
        await transcribePiece(index)
      } catch {
        await new Promise((r) => setTimeout(r, 5000))
        await transcribePiece(index).catch(() => {})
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
