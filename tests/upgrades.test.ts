import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, createDemoMeetings } from '../src/db/database'
import { MeetingPersistenceQueue } from '../src/db/persistence'
import { transcribeLiveWindow } from '../src/services/aiService'
import { sanitizeSpreadsheetText } from '../src/services/exportService'
import { isAbortError, postGeminiGenerateContent, resetGeminiAvailability } from '../src/services/geminiClient'
import type { Meeting } from '../src/types/meeting'
import { mixToMono } from '../src/utils/audioSplit'
import { correctMeeting } from '../src/utils/correction'
import { PasswordRequiredError, decryptBlob, encryptBlob, isEncryptedBackup } from '../src/utils/crypto'
import { dedupeQuestions, dedupeReviewerInquiries } from '../src/utils/dedupe'
import { computePcmRms, isSilentPcm } from '../src/utils/pcm'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  resetGeminiAvailability()
})

describe('stereo audio downmix', () => {
  it('averages all channels so right-channel voices are preserved', () => {
    const left = new Float32Array([0.8, 0, -0.4])
    const right = new Float32Array([0, 0.6, 0.4])
    const mono = mixToMono({
      numberOfChannels: 2,
      length: 3,
      getChannelData: (ch: number) => (ch === 0 ? left : right),
    })
    expect(mono[0]).toBeCloseTo(0.4, 5)
    expect(mono[1]).toBeCloseTo(0.3, 5)
    expect(mono[2]).toBeCloseTo(0, 5)
  })
})

describe('VAD silence gating', () => {
  it('detects silence vs speech energy', () => {
    const silent = new Int16Array(1600).fill(5)
    const spoken = new Int16Array(1600).map((_, i) => Math.round(Math.sin(i / 10) * 8000))
    expect(isSilentPcm(silent)).toBe(true)
    expect(isSilentPcm(spoken)).toBe(false)
    expect(computePcmRms(spoken)).toBeGreaterThan(0.1)
  })
})

describe('spreadsheet formula sanitization', () => {
  it('neutralizes formula prefixes while keeping normal text and empty placeholders clean', () => {
    expect(sanitizeSpreadsheetText('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)")
    expect(sanitizeSpreadsheetText('+100萬元')).toBe("'+100萬元")
    expect(sanitizeSpreadsheetText('- 建議修正圖 4-2')).toBe("'- 建議修正圖 4-2")
    expect(sanitizeSpreadsheetText('@admin')).toBe("'@admin")
    expect(sanitizeSpreadsheetText('')).toBe('—')
    expect(sanitizeSpreadsheetText('-')).toBe('—')
    expect(sanitizeSpreadsheetText('遵照辦理。')).toBe('遵照辦理。')
  })
})

describe('MeetingPersistenceQueue', () => {
  it('coalesces rapid keystrokes and writes in order without losing the final value', async () => {
    vi.useFakeTimers()
    const written: string[] = []
    const queue = new MeetingPersistenceQueue(
      async (m) => {
        written.push(m.title)
      },
      () => {},
      200
    )
    const base = createDemoMeetings()[0]
    queue.schedule({ ...base, title: '會' })
    queue.schedule({ ...base, title: '會議' })
    queue.schedule({ ...base, title: '會議紀錄' })
    expect(written).toEqual([])
    await vi.advanceTimersByTimeAsync(250)
    expect(written).toEqual(['會議紀錄'])
    queue.dispose()
  })

  it('reports failures and clears them on subsequent success', async () => {
    const states: boolean[] = []
    let fail = true
    const queue = new MeetingPersistenceQueue(
      async () => {
        if (fail) throw new Error('QuotaExceededError')
      },
      (hasFail) => states.push(hasFail),
      0
    )
    const base = createDemoMeetings()[0]
    queue.schedule(base, true)
    await queue.flushAll()
    expect(states.at(-1)).toBe(true)

    fail = false
    queue.schedule({ ...base, title: 'ok' }, true)
    await queue.flushAll()
    expect(states.at(-1)).toBe(false)
    queue.dispose()
  })
})

describe('question and inquiry deduplication', () => {
  it('filters out near-duplicate committee questions and reviewer inquiries', () => {
    const demo = createDemoMeetings()[0]
    const dupQ = { ...demo.questions[0], id: 'dup', questionText: demo.questions[0].questionText }
    const freshQ = { ...demo.questions[0], id: 'new', questionText: '請補充夜間照明設計與電力維管經費分析。' }
    expect(dedupeQuestions(demo.questions, [dupQ, freshQ]).map((q) => q.id)).toEqual(['new'])

    const existingInq = demo.reviewerInquiries || []
    const dupInq = { ...existingInq[0], id: 'dup-ri' }
    const freshInq = {
      ...existingInq[0],
      id: 'new-ri',
      formalComment: '請補充橋梁耐震檢測報告與基礎沖刷防護設計。',
    }
    expect(dedupeReviewerInquiries(existingInq, [dupInq, freshInq]).map((i) => i.id)).toEqual(['new-ri'])
  })
})

describe('full-meeting correction', () => {
  it('updates transcript, questions, reviewer inquiries, and summary consistently', () => {
    const base: Meeting = {
      ...createDemoMeetings()[0],
      summary: {
        executiveSummary: '檢討巴掌二橋方案',
        keyDecisions: ['巴掌二橋採方案一'],
        decisionQuotes: { '巴掌二橋採方案一': '巴掌二橋先做' },
        policyHighlights: ['巴掌二橋列優先'],
        actionItems: [{ id: 'a1', horizon: '短期', task: '巴掌二橋現勘', owner: '', dueDate: '', done: false }],
        updatedAt: 0,
      },
      reviewerInquiries: [
        {
          ...(createDemoMeetings()[0].reviewerInquiries![0]),
          evidenceGap: '巴掌二橋數據未核對',
          formalComment: '請補充巴掌二橋斷面圖',
        },
      ],
    }
    const fixed = correctMeeting(base, '巴掌二橋', '八掌二橋')
    expect(fixed.summary.executiveSummary).toBe('檢討八掌二橋方案')
    expect(fixed.summary.keyDecisions).toEqual(['八掌二橋採方案一'])
    expect(fixed.summary.decisionQuotes).toEqual({ '八掌二橋採方案一': '八掌二橋先做' })
    expect(fixed.summary.policyHighlights).toEqual(['八掌二橋列優先'])
    expect(fixed.summary.actionItems[0].task).toBe('八掌二橋現勘')
    expect(fixed.reviewerInquiries?.[0].formalComment).toBe('請補充八掌二橋斷面圖')
  })
})

describe('encrypted backups (Web Crypto AES-256-GCM)', () => {
  it('round-trips encrypted blobs and rejects missing or wrong passwords', async () => {
    const payload = new Blob(['機密審查會議資料 12345'], { type: 'application/zip' })
    const encrypted = await encryptBlob(payload, 'Secret#2026')
    expect(await isEncryptedBackup(encrypted)).toBe(true)
    expect(await isEncryptedBackup(payload)).toBe(false)

    await expect(decryptBlob(encrypted, '')).rejects.toBeInstanceOf(PasswordRequiredError)
    await expect(decryptBlob(encrypted, 'wrong-password')).rejects.toThrow('解密失敗')

    const decrypted = await decryptBlob(encrypted, 'Secret#2026')
    expect(await decrypted.text()).toBe('機密審查會議資料 12345')
  })
})

describe('AI cancellation and OpenAI-compatible live transcription', () => {
  it('aborts Gemini requests immediately without trying fallback models', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      throw new DOMException('Aborted', 'AbortError')
    })
    const controller = new AbortController()
    controller.abort()
    await expect(
      postGeminiGenerateContent('k', 'gemini-3.5-flash-lite', {}, 'test', { signal: controller.signal })
    ).rejects.toSatisfy((err: unknown) => isAbortError(err))
    expect(calls).toBe(0)
  })

  it('supports OpenAI-compatible / self-hosted servers in transcribeLiveWindow', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/audio/transcriptions')) {
        return Response.json({ segments: [{ start: 4, text: '請補充第 12 頁經費明細' }] })
      }
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                transcript: [{ timestampSec: 4, speaker: '審查委員 A', role: '審查委員', text: '請補充第 12 頁經費明細。' }],
                newQuestions: [{ timestampSec: 4, speaker: '審查委員 A', questionText: '請補充第 12 頁經費明細。' }],
              }),
            },
          },
        ],
      })
    })
    const { entries, questions } = await transcribeLiveWindow({
      audio: new Blob(['wav']),
      startSec: 200,
      endSec: 245,
      meeting: createDemoMeetings()[0],
      glossary: [],
      speakerMarks: [],
      settings: {
        ...DEFAULT_AI_SETTINGS,
        provider: 'openai-compatible',
        openaiBaseUrl: 'http://localhost:9000/v1',
        openaiApiKey: '',
      },
    })
    expect(entries[0]).toMatchObject({ timestampSec: 204, speaker: '審查委員 A', isRefined: true })
    expect(questions[0].timestampSec).toBe(204)
  })
})
