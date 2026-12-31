import type { Meeting } from '../types/meeting'
import { locateQuote } from './evidence'
import { type FactKind, extractFacts } from './facts'

export type CheckKind = '查無依據' | '聽不清楚' | FactKind

export interface CheckItem {
  /** Changes when the text changes, so an edited item has to be checked again. */
  key: string
  kind: CheckKind
  where: string
  text: string
  /** What to look at, such as the numbers involved. */
  detail: string
  timestampSec: number | null
  entryId?: string
}

export const CHECK_KINDS: CheckKind[] = ['查無依據', '聽不清楚', '法規年份', '頁碼', '數字']

function hash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/** Everything a person should compare with the recording or the documents before it is sent out. */
export function buildCheckList(meeting: Meeting): CheckItem[] {
  const items: CheckItem[] = []
  const add = (id: string, item: Omit<CheckItem, 'key'>) =>
    items.push({ ...item, key: `${id}|${item.kind}|${hash(item.text + item.detail)}` })

  const known = new Set<string>()
  for (const source of [...meeting.transcript.map((t) => t.text), ...meeting.referenceDocs.map((d) => d.content)]) {
    for (const fact of extractFacts(source)) known.add(fact.value)
  }
  const unsupported = (text: string) => [
    ...new Set(extractFacts(text).filter((f) => !known.has(f.value)).map((f) => f.text)),
  ]
  const checkWritten = (id: string, where: string, text: string, timestampSec: number | null) => {
    const missing = unsupported(text)
    if (missing.length) {
      add(id, { kind: '查無依據', where, text, detail: `逐字稿與參考資料中都沒有：${missing.join('、')}`, timestampSec })
    }
  }

  for (const q of meeting.questions) {
    const where = `意見 #${q.orderNo}`
    if (q.sourceQuote !== undefined && !locateQuote(meeting.transcript, q.sourceQuote, q.timestampSec)) {
      add(q.id, { kind: '查無依據', where, text: q.questionText, detail: '逐字稿中找不到對應的原話', timestampSec: q.timestampSec })
    }
    checkWritten(`${q.id}-q`, where, [q.questionText, q.pageRef, q.regulationRef].filter(Boolean).join('｜'), q.timestampSec)
    checkWritten(`${q.id}-s`, `${where} 口頭回覆`, q.spokenReplyDraft, q.timestampSec)
    checkWritten(`${q.id}-f`, `${where} 辦理情形`, q.formalResponse, q.timestampSec)
  }
  meeting.summary.keyDecisions.forEach((decision, i) => {
    const where = `決議 ${i + 1}`
    const quote = meeting.summary.decisionQuotes?.[decision]
    const entry = quote ? locateQuote(meeting.transcript, quote) : null
    if (quote !== undefined && !entry) {
      add(`d${i}`, { kind: '查無依據', where, text: decision, detail: '逐字稿中找不到對應的原話', timestampSec: null })
    }
    checkWritten(`d${i}-t`, where, decision, entry?.timestampSec ?? null)
  })
  for (const a of meeting.summary.actionItems) checkWritten(a.id, '待辦事項', `${a.task}（${a.dueDate}）`, null)
  checkWritten('summary', '重點摘要', meeting.summary.executiveSummary, null)

  for (const t of meeting.transcript) {
    if (t.source === 'manual') continue
    const base = { where: `${t.speaker}`, text: t.text, timestampSec: t.timestampSec, entryId: t.id }
    if (/聽不清楚|無法辨識/.test(t.text)) add(t.id, { ...base, kind: '聽不清楚', detail: '請聽錄音補上內容' })
    const facts = extractFacts(t.text)
    const kind = (['法規年份', '頁碼', '數字'] as const).find((k) => facts.some((f) => f.kind === k))
    if (kind) add(t.id, { ...base, kind, detail: [...new Set(facts.map((f) => f.text))].join('、') })
  }
  return items.sort((a, b) => CHECK_KINDS.indexOf(a.kind) - CHECK_KINDS.indexOf(b.kind))
}
