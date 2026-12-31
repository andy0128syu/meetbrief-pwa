import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, createDemoMeetings } from '../src/db/database'
import { digestReferenceFile, generateFullMeetingSummary, generateSpokenReplyForQuestion } from '../src/services/aiService'
import type { Meeting, TranscriptEntry } from '../src/types/meeting'
import { selectReferenceText } from '../src/utils/referenceSelect'
import { createZip, readZip } from '../src/utils/zip'

afterEach(() => vi.unstubAllGlobals())

const stubGemini = (reply: (prompt: string, n: number) => string) => {
  const prompts: string[] = []
  vi.stubGlobal('FileReader', class {
    result = 'data:;base64,AA=='
    onloadend: (() => void) | null = null
    readAsDataURL() { queueMicrotask(() => this.onloadend?.()) }
  })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).contents[0].parts.at(-1).text as string
    prompts.push(prompt)
    return Response.json({ candidates: [{ content: { parts: [{ text: reply(prompt, prompts.length) }] } }] })
  })
  return prompts
}
const settings = { ...DEFAULT_AI_SETTINGS, geminiApiKey: 'k' }
const line = (i: number, text: string): TranscriptEntry => ({
  id: `t${i}`, timestampSec: i * 10, speaker: '甲', role: '審查委員', text, source: 'ai-audio', isRefined: true,
})
const longDoc = Array.from({ length: 200 }, (_, i) => `P.${i + 1}：一般說明文字${'內容'.repeat(100)}`)
longDoc[149] = 'P.150：尖峰小時交通量為 1,234 輛，服務水準 C 級'

it('finds the relevant page deep inside a long document', () => {
  const docs = [{ id: 'd', title: '報告書', content: longDoc.join('\n'), addedAt: 0 }]
  const byText = selectReferenceText(docs, '請說明尖峰小時交通量', 5_000)
  expect(byText.partial).toBe(true)
  expect(byText.text.length).toBeLessThan(5_200)
  expect(byText.text).toContain('1,234 輛')
  expect(selectReferenceText(docs, '第 77 頁的說明', 5_000).text).toContain('P.77：')
  expect(selectReferenceText([{ ...docs[0], content: '短' }], '', 100)).toEqual({ text: '### 參考資料 1：報告書\n短', partial: false })
})

it('replies use the PDF digest and the talk around that question', async () => {
  const prompts = stubGemini(() => '{"spokenReplyDraft":"a","formalResponse":"b"}')
  const base = createDemoMeetings()[0]
  const meeting: Meeting = {
    ...base,
    transcript: Array.from({ length: 100 }, (_, i) => line(i, `發言${i}號`)),
    referenceDocs: [{ id: 'd', title: '報告書', content: longDoc.join('\n'), addedAt: 0, sourceFileId: 'pdf' }],
  }
  const question = { ...base.questions[0], timestampSec: 200, questionText: '尖峰小時交通量是否更新', pageRef: '' }
  await generateSpokenReplyForQuestion({ question, meeting, settings, glossary: [] })
  expect(prompts[0]).toContain('1,234 輛')
  expect(prompts[0]).toContain('發言20號')
  expect(prompts[0]).not.toContain('發言99號')
})

it('summaries read to the end of a long meeting', async () => {
  const prompts = stubGemini(() => '{"executiveSummary":"s"}')
  const transcript = Array.from({ length: 1500 }, (_, i) => line(i, `第${i}段${'字'.repeat(40)}`))
  await generateFullMeetingSummary({ meeting: { ...createDemoMeetings()[0], transcript }, settings, glossary: [] })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('第1499段')
})

it('self-hosted models get notes covering every part instead', async () => {
  const prompts: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const prompt = JSON.parse(String(init.body)).messages[1].content as string
    prompts.push(prompt)
    const content = prompt.includes('"notes"') ? `{"notes":"重點${prompts.length}"}` : '{"executiveSummary":"s"}'
    return Response.json({ choices: [{ message: { content } }] })
  })
  const transcript = Array.from({ length: 800 }, (_, i) => line(i, `第${i}段${'字'.repeat(40)}`))
  await generateFullMeetingSummary({
    meeting: { ...createDemoMeetings()[0], transcript },
    settings: { ...settings, provider: 'openai-compatible', openaiBaseUrl: 'http://localhost:11434/v1' },
    glossary: [],
  })
  expect(prompts.length).toBeGreaterThan(2)
  expect(prompts.at(-2)).toContain('第799段')
  expect(prompts.at(-1)).toContain('重點1')
})

it('digests a PDF across several replies, keeping printed page numbers', async () => {
  const prompts = stubGemini((_p, n) =>
    n === 1
      ? '{"pages":[{"page":1,"label":"","points":"封面"},{"page":12,"label":"9","points":"交通量"},{"page":13,"poi'
      : '{"pages":[{"page":12,"label":"9","points":"重複"},{"page":13,"label":"10","points":"經費"}]}'
  )
  const file = { id: 'f', meetingId: 'm', fileName: 'a.pdf', mimeType: 'application/pdf', docKind: '報告書' as const, sizeBytes: 1, createdAt: 0, blob: new Blob(['x']) }
  const r = await digestReferenceFile({ file, settings, glossary: [] })
  expect(prompts[1]).toContain('第 13 頁開始')
  expect(r).toEqual({ content: 'P.1：封面\nP.9（PDF 第 12 頁）：交通量\nP.10（PDF 第 13 頁）：經費', pages: 3, incomplete: false })
})

it('zip round trip, and refuses a damaged file', async () => {
  const audio = new Uint8Array(100_000).map((_, i) => i % 251)
  const zip = await createZip([{ path: '會議/錄音.m4a', blob: new Blob([audio]) }, { path: 'a.json', blob: new Blob(['{}']) }])
  const files = await readZip(zip)
  expect(new Uint8Array(await files.get('會議/錄音.m4a')!.arrayBuffer())).toEqual(audio)
  const bytes = new Uint8Array(await zip.arrayBuffer())
  bytes[5_000] ^= 1
  await expect(readZip(new Blob([bytes]))).rejects.toThrow('已損壞')
  await expect(readZip(zip.slice(0, 60_000))).rejects.toThrow('已損壞')
})
