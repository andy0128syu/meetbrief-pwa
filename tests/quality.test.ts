import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_SETTINGS, createDemoMeetings } from '../src/db/database'
import { compareCaseItems, generateFullMeetingSummary, suggestSpeakerMerges } from '../src/services/aiService'
import type { Meeting, TranscriptEntry } from '../src/types/meeting'
import { caseItems, meetingsOfCase, patchCaseItem } from '../src/utils/cases'
import { buildCheckList } from '../src/utils/checkList'
import { correctMeeting, suggestCorrection } from '../src/utils/correction'
import { locateQuote } from '../src/utils/evidence'
import { extractFacts, parseNumber } from '../src/utils/facts'
import { renameSpeakers, speakerSnapshot } from '../src/utils/speakers'

afterEach(() => vi.unstubAllGlobals())
const settings = { ...DEFAULT_AI_SETTINGS, geminiApiKey: 'k' }
const say = (sec: number, text: string, speaker = '甲'): TranscriptEntry => ({
  id: `t${sec}`, timestampSec: sec, speaker, role: '審查委員', text, source: 'ai-audio', isRefined: true,
})
const blank = (over: Partial<Meeting> = {}): Meeting => ({
  ...createDemoMeetings()[0], questions: [], reviewerInquiries: [], referenceDocs: [], transcript: [],
  summary: { executiveSummary: '', keyDecisions: [], policyHighlights: [], actionItems: [], updatedAt: 0 }, ...over,
})
const question = createDemoMeetings()[0].questions[0]
const reply = (value: unknown) => {
  const prompts: string[] = []
  vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
    prompts.push(JSON.parse(String(init.body)).contents[0].parts.at(-1).text)
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] })
  })
  return prompts
}

describe('evidence', () => {
  const transcript = [say(10, '請補充尖峰小時的'), say(14, '交通量調查資料。'), say(90, '經費部分請再檢討'), say(300, '經費部分請再檢討')]
  it('finds quotes across entries, near the given time, and with small differences', () => {
    expect(locateQuote(transcript, '尖峰小時的交通量調查')?.id).toBe('t10')
    expect(locateQuote(transcript, '經費部分請再檢討', 280)?.id).toBe('t300')
    expect(locateQuote(transcript, '請補充尖峰小時交通量調查資料')?.id).toBe('t10')
  })
  it('does not invent a source', () => {
    expect(locateQuote(transcript, '橋梁耐震係數需要重新計算')).toBeNull()
    expect(locateQuote(transcript, '')).toBeNull()
  })
})

describe('facts', () => {
  it.each([['31萬', 310000], ['31 萬', 310000], ['三十一萬', 310000], ['一一四', 114], ['十五', 15], ['二點五', 2.5], ['1,234', 1234], ['兩百零三', 203], ['一億兩千萬', 120000000]])(
    'parses %s', (text, value) => expect(parseNumber(text)).toBe(value)
  )
  it('classifies and normalises', () => {
    expect(extractFacts('第9頁、P.12，114年版，成長百分之十五，共三十一萬元').map((f) => [f.kind, f.value])).toEqual([
      ['頁碼', '頁碼9'], ['頁碼', '頁碼12'], ['法規年份', '法規年份114'], ['數字', '15'], ['數字', '310000'],
    ])
    expect(extractFacts('增加 31 萬元')[0].value).toBe('310000')
    expect(extractFacts('第一點，一個人有三種看法，第2項')).toEqual([])
  })
})

describe('check list', () => {
  const meeting = blank({
    transcript: [say(5, '經費增加三十一萬元，見第九頁'), say(20, '這裡（聽不清楚）請確認')],
    questions: [
      { ...question, id: 'ok', sourceQuote: '經費增加三十一萬元', questionText: '經費增加31萬元', pageRef: 'P.9', regulationRef: '', spokenReplyDraft: '', formalResponse: '' },
      { ...question, id: 'bad', sourceQuote: '完全沒有人說過的話', questionText: '請說明', pageRef: '', regulationRef: '', spokenReplyDraft: '', formalResponse: '已修正於第 88 頁' },
    ],
  })
  it('flags what has no basis and leaves what does', () => {
    const list = buildCheckList(meeting)
    const missing = list.filter((i) => i.kind === '查無依據')
    expect(missing).toHaveLength(2)
    expect(missing.map((i) => i.detail).join()).toContain('第 88 頁')
    expect(list.some((i) => i.kind === '聽不清楚')).toBe(true)
    expect(new Set(list.map((i) => i.key)).size).toBe(list.length)
  })
  it('asks again after the text changed', () => {
    const key = buildCheckList(meeting).find((i) => i.entryId === 't5')!.key
    const edited = { ...meeting, transcript: [say(5, '經費增加三十二萬元，見第九頁')] }
    expect(buildCheckList(edited).find((i) => i.entryId === 't5')!.key).not.toBe(key)
  })
})

describe('learning from corrections', () => {
  it.each([
    ['請看巴掌二橋的圖', '請看八掌二橋的圖', { wrong: '巴掌二', right: '八掌二' }],
    ['歐弟表要重跑', 'OD表要重跑', { wrong: '歐弟表', right: 'OD表' }],
    ['改在西區新橋', '改在西區星橋', { wrong: '西區新橋', right: '西區星橋' }],
  ])('%s', (a, b, expected) => {
    const got = suggestCorrection(a, b)!
    expect(a.replace(got.wrong, got.right)).toBe(b)
    expect(expected.wrong).toContain(got.wrong)
  })
  it('ignores rewrites and punctuation', () => {
    expect(suggestCorrection('好的', '好的。')).toBeNull()
    expect(suggestCorrection('今天討論甲案，明天再議', '本次會議先討論乙案，其餘下週')).toBeNull()
  })
  it('fixes the whole meeting', () => {
    const m = correctMeeting(blank({ transcript: [say(1, '歐弟表'), say(2, '看歐弟表')] }), '歐弟表', 'OD表')
    expect(m.transcript.map((t) => t.text)).toEqual(['OD表', '看OD表'])
  })
})

describe('speakers', () => {
  const meeting = blank({ transcript: [say(0, '一', '委員 A'), say(9, '二', '委員 1'), say(18, '三', '科長'), say(27, '四', '委員 1')] })
  it('merges and can be undone', () => {
    const merged = renameSpeakers(meeting, new Map([['委員 1', '委員 A']]))
    expect(merged.transcript.map((t) => t.speaker)).toEqual(['委員 A', '委員 A', '科長', '委員 A'])
    expect(speakerSnapshot(meeting)(merged).transcript).toEqual(meeting.transcript)
  })
  it('drops impossible suggestions', async () => {
    reply({ merges: [{ from: ['委員 A', '不存在'], to: '委員 1', reason: 'r' }, { from: ['委員 1'], to: '科長' }, { from: ['科長'], to: '某人' }] })
    const r = await suggestSpeakerMerges({ meeting, audioSegments: [], settings })
    expect(r).toEqual({ merges: [{ from: ['委員 A'], to: '委員 1', reason: 'r' }], usedVoice: false })
  })
})

describe('cases', () => {
  const first = blank({ id: 'm1', projectCode: ' A-01 星河路', dateStr: '2026-10-01', questions: [{ ...question, id: 'q1', status: 'answered' }] })
  const second = blank({ id: 'm2', projectCode: 'a-01星河路', dateStr: '2026-12-01', transcript: [say(3, '報告書第九頁已經更新交通量')] })
  it('groups by project code and keeps answered opinions open until closed', () => {
    const group = meetingsOfCase([second, blank({ id: 'x', projectCode: '' }), first], 'A-01 星河路')
    expect(group.map((m) => m.id)).toEqual(['m1', 'm2'])
    const [item] = caseItems(group)
    expect(item.closed).toBe(false)
    expect(caseItems([patchCaseItem(first, item, { closed: true })])[0].closed).toBe(true)
  })
  it('compares open opinions with the new meeting', async () => {
    const prompts = reply({ results: [{ no: 1, result: '已回應', quote: '已經更新交通量', note: 'n' }, { no: 7, result: '已回應' }] })
    const r = await compareCaseItems({ items: caseItems([first]), meeting: second, settings, glossary: [] })
    expect(prompts[0]).toContain('已經更新交通量')
    expect([...r]).toEqual([['q1', { result: '已回應', quote: '已經更新交通量', note: 'n' }]])
  })
})

it('keeps the quote behind each decision', async () => {
  reply({ executiveSummary: 's', keyDecisions: [{ text: '決議一', sourceQuote: '原話' }, '舊格式'] })
  const { summary } = await generateFullMeetingSummary({ meeting: blank({ transcript: [say(1, '原話')] }), settings, glossary: [] })
  expect(summary.keyDecisions).toEqual(['決議一', '舊格式'])
  expect(summary.decisionQuotes).toEqual({ 決議一: '原話', 舊格式: '' })
})
