import type { ReferenceDoc } from '../types/meeting'

const CHUNK_CHARS = 500

function chunk(content: string): string[] {
  const chunks: string[] = []
  for (const line of content.split(/\n+/)) {
    const text = line.trim()
    if (!text) continue
    for (let at = 0; at < text.length; at += CHUNK_CHARS) chunks.push(text.slice(at, at + CHUNK_CHARS))
  }
  return chunks
}

/** Two-character pieces work for Chinese, which has no spaces between words. */
function bigrams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/[\s，。、；：「」（）()！？!?,.:;]/g, '')
  const out = new Set<string>()
  for (let i = 0; i < clean.length - 1; i += 1) out.add(clean.slice(i, i + 2))
  return out
}

/** Page numbers named in the text, such as 第 9 頁 or P.9. */
function pageNumbers(text: string): Set<string> {
  return new Set([...text.matchAll(/第\s*(\d+)\s*頁|\bP\.?\s*(\d+)/gi)].map((m) => m[1] ?? m[2]))
}

/**
 * Fits reference documents into a character budget. Everything is used when it
 * fits; otherwise the passages closest to the query, in their original order.
 */
export function selectReferenceText(
  refs: ReferenceDoc[],
  query: string,
  budget: number
): { text: string; partial: boolean } {
  const items = refs.flatMap((ref, doc) => chunk(ref.content).map((text) => ({ doc, text })))
  const total = items.reduce((sum, item) => sum + item.text.length, 0)
  let chosen = new Set(items)

  if (total > budget) {
    const wanted = bigrams(query)
    const pages = pageNumbers(query)
    // Terms found in most passages say nothing about which one is relevant
    const frequency = new Map<string, number>()
    const grams = items.map((item) => bigrams(item.text))
    for (const set of grams) for (const g of set) if (wanted.has(g)) frequency.set(g, (frequency.get(g) ?? 0) + 1)
    const ranked = items
      .map((item, i) => {
        let score = 0
        for (const g of grams[i]) if (frequency.has(g)) score += Math.log(1 + items.length / frequency.get(g)!)
        for (const page of pageNumbers(item.text)) if (pages.has(page)) score += 50
        return { item, score }
      })
      .sort((a, b) => b.score - a.score)
    chosen = new Set()
    let used = 0
    for (const { item } of ranked) {
      if (used + item.text.length > budget) continue
      chosen.add(item)
      used += item.text.length
    }
  }

  const blocks = refs
    .map((ref, doc) => {
      const lines = items.filter((item) => item.doc === doc && chosen.has(item)).map((item) => item.text)
      return lines.length ? `### 參考資料 ${doc + 1}：${ref.title}\n${lines.join('\n')}` : ''
    })
    .filter(Boolean)
  return { text: blocks.join('\n\n'), partial: chosen.size < items.length }
}
