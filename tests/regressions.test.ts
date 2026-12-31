import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, DEFAULT_GLOSSARY, migrateGlossaryTerm } from '../src/db/database'
import { transcribeAndAnalyzeAudioFile } from '../src/services/aiService'
import { AIServiceError, postGeminiGenerateContent, resetGeminiAvailability } from '../src/services/geminiClient'
import type { AISettings, TranscriptEntry } from '../src/types/meeting'
import { applyGlossaryCorrections, formatLocalDate } from '../src/utils/format'
import { parseModelJson } from '../src/utils/json'

describe('glossary corrections', () => {
  it.each([
    '副局長指示', '嘉義縣人力發展所', '經費增加31萬元', '交通量增加68%', '自然成長率採2%',
    '第四道車道', '只派一人出席', '漸變段長度不足', '輔導協會', '地區新建工程', '會入選',
  ])('keeps correct wording: %s', (text) => {
    expect(applyGlossaryCorrections(text, DEFAULT_GLOSSARY)).toBe(text)
  })

  it('fixes misrecognitions and is stable when applied again', () => {
    const once = applyGlossaryCorrections('巴掌二橋的歐弟表要重跑，嘉六八也是', DEFAULT_GLOSSARY)
    expect(once).toBe('八掌二橋的OD表要重跑，嘉68也是')
    expect(applyGlossaryCorrections(once, DEFAULT_GLOSSARY)).toBe(once)
  })

  it('never rewrites an alias inside its own correct term', () => {
    const glossary = [{ id: 'x', term: '副局長', aliases: ['副局'], category: '' }]
    expect(applyGlossaryCorrections('副局與副局長', glossary)).toBe('副局長與副局長')
  })

  it('migrates stored built-in terms but keeps custom aliases', () => {
    const stored = { id: 'g-10', term: '嘉31', aliases: ['加31', '嘉三一', '自訂'], category: '道路編號' }
    expect(migrateGlossaryTerm(stored)).toMatchObject({ aliases: ['嘉三一', '自訂'], contextAliases: ['加31'] })
  })
})

describe('parseModelJson', () => {
  it('keeps finished entries of a cut-off reply', () => {
    expect(parseModelJson('{"transcript":[{"text":"第一}點"},{"text":"第二')).toEqual({
      value: { transcript: [{ text: '第一}點' }] },
      truncated: true,
    })
  })
  it('accepts fences and trailing prose', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ value: { a: 1 }, truncated: false })
    expect(parseModelJson('{"a":1} 以上')).toEqual({ value: { a: 1 }, truncated: false })
  })
  it('fails with a readable message', () => {
    expect(() => parseModelJson('{"a":"b')).toThrow('AI 回覆的內容不完整')
  })
})

describe('audio transcription', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetGeminiAvailability()
  })

  const run = async (replies: Array<string | number>, provider: 'gemini' | 'openai-compatible' = 'gemini', overrides: Partial<AISettings> = {}) => {
    const prompts: string[] = []
    const forms: FormData[] = []
    vi.stubGlobal('FileReader', class {
      result = 'data:;base64,AA=='
      onloadend: (() => void) | null = null
      readAsDataURL() { queueMicrotask(() => this.onloadend?.()) }
    })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const next = replies.shift()
      if (typeof next === 'number') return new Response('error', { status: next })
      if (url.endsWith('/audio/transcriptions')) {
        forms.push(init.body as FormData)
        return new Response(next)
      }
      prompts.push(String(init.body))
      return Response.json(provider === 'gemini'
        ? { candidates: [{ content: { parts: [{ text: next }] } }] }
        : { choices: [{ message: { content: next } }] })
    })
    let transcript: TranscriptEntry[] = []
    const result = await transcribeAndAnalyzeAudioFile({
      file: new Blob(['x']), fileName: 'a.m4a', offsetSec: 100, glossary: [{ id: 'k', term: 'OD<表>', aliases: [], category: '' }], referenceDocs: [], meetingTitle: 'T',
      settings: { ...DEFAULT_AI_SETTINGS, provider, geminiApiKey: 'k', openaiApiKey: 'k', ...overrides },
      onTranscript: (entries) => { transcript = entries },
    })
    return { ...result, transcript, prompts, forms }
  }

  it('continues after a truncated reply without duplicates', async () => {
    const r = await run([
      '{"transcript":[{"timestampSec":0,"text":"甲"},{"timestampSec":30,"text":"乙"},{"timestampSec":60,"te',
      '{"transcript":[{"timestampSec":30,"text":"乙"},{"timestampSec":60,"text":"丙"}]}',
      '{"questions":[{"timestampSec":130,"questionText":"問"}]}',
    ])
    expect(r.transcript.map((t) => [t.timestampSec, t.text])).toEqual([[100, '甲'], [130, '乙'], [160, '丙']])
    expect(r.prompts[1]).toContain('第 30 秒')
    expect(r.questions[0].timestampSec).toBe(130)
    expect(r.warnings).toEqual([])
  })

  it('keeps the transcript when the analysis step fails', async () => {
    const r = await run(['{"transcript":[{"timestampSec":0,"text":"甲"}]}', 500])
    expect(r.transcript).toHaveLength(1)
    expect(r.warnings[0]).toContain('委員意見與摘要未能產生')
  })

  it('self-hosted servers keep the Whisper interface; raw text survives failed refinement', async () => {
    const r = await run(['{"segments":[{"start":5,"text":"原文"}]}', 500, '{"questions":[]}'], 'openai-compatible', {
      openaiBaseUrl: 'http://localhost:9000/v1',
    })
    expect(r.forms[0].get('model')).toBe('whisper-1')
    expect(r.transcript[0]).toMatchObject({ timestampSec: 105, text: '原文', isRefined: false })
  })

  it('official OpenAI uses gpt-transcribe and retries without optional parameters', async () => {
    const r = await run(
      ['{"text":"原文"}', 400, '{"transcript":[{"timestampSec":0,"text":"修正"}]}', '{"questions":[]}'],
      'openai-compatible'
    )
    expect(r.forms[0].get('model')).toBe('gpt-transcribe')
    expect(r.forms[0].has('response_format')).toBe(false)
    expect(r.forms[0].getAll('languages[]')).toEqual(['zh', 'en'])
    expect(r.forms[0].get('keywords[]')).toBe('OD 表')
    expect(JSON.parse(r.prompts[0])).toMatchObject({ model: 'gpt-6-luna' })
    expect(JSON.parse(r.prompts[0]).temperature).toBeUndefined()
    expect(r.transcript[0].text).toBe('修正')
  })
})

describe('Gemini availability', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    resetGeminiAvailability()
  })
  const stub = (reply: (model: string) => number | Error) => {
    const used: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const model = /models\/(.+):/.exec(url)![1]
      used.push(model)
      const next = reply(model)
      if (next instanceof Error) throw next
      return new Response('{}', { status: next })
    })
    return used
  }
  const lite = 'gemini-3.5-flash-lite'

  it('moves to another model on 503 and avoids the busy one for a while', async () => {
    const used = stub((m) => (m === lite ? 503 : 200))
    await postGeminiGenerateContent('k', lite, {}, 'x')
    await postGeminiGenerateContent('k', lite, {}, 'x')
    expect(used).toEqual([lite, 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite'])
  })

  it('waits and tries again when every model is busy', async () => {
    vi.useFakeTimers()
    let calls = 0
    stub(() => (++calls <= 4 ? 503 : 200))
    const pending = postGeminiGenerateContent('k', lite, {}, 'x')
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await pending).ok).toBe(true)
  })

  it('does not retry a rejected key', async () => {
    const used = stub(() => 403)
    await expect(postGeminiGenerateContent('k', lite, {}, 'x')).rejects.toBeInstanceOf(AIServiceError)
    expect(used).toHaveLength(1)
  })
})

it('uses the local calendar date', () => {
  expect(formatLocalDate(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05')
})
