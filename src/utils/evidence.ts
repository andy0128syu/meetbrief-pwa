import type { TranscriptEntry } from '../types/meeting'

const normalize = (text: string) => text.toLowerCase().replace(/[\s，。、；：「」『』（）()！？!?,.:;…—-]/g, '')

const pairs = (text: string) => {
  const out = new Set<string>()
  for (let i = 0; i < text.length - 1; i += 1) out.add(text.slice(i, i + 2))
  return out
}

const MIN_QUOTE = 4
const MIN_OVERLAP = 0.7

// Per-entry WeakMap avoids re-normalizing 1,000+ unchanged transcript rows on every new caption
const normalizedEntryCache = new WeakMap<TranscriptEntry, string>()
const transcriptCache = new WeakMap<TranscriptEntry[], { texts: string[]; found: Map<string, TranscriptEntry | null> }>()

function getNormalizedText(entry: TranscriptEntry): string {
  let cached = normalizedEntryCache.get(entry)
  if (cached === undefined) {
    cached = normalize(entry.text)
    normalizedEntryCache.set(entry, cached)
  }
  return cached
}

/**
 * Finds the transcript entry a quote was taken from, so a claim by the AI can be
 * checked against what was said. Null means nobody said it, as far as we know.
 */
export function locateQuote(transcript: TranscriptEntry[], quote: string, nearSec = 0): TranscriptEntry | null {
  let known = transcriptCache.get(transcript)
  if (!known) {
    known = { texts: transcript.map(getNormalizedText), found: new Map() }
    transcriptCache.set(transcript, known)
  }
  const key = `${nearSec}|${quote}`
  const hit = known.found.get(key)
  if (hit !== undefined) return hit

  const { texts } = known
  const wanted = normalize(quote)
  let best: TranscriptEntry | null = null
  if (wanted.length >= MIN_QUOTE) {
    const distance = (i: number) => Math.abs(transcript[i].timestampSec - nearSec)
    let bestAt = -1
    for (let i = 0; i < texts.length; i += 1) {
      // One sentence is often split over neighbouring entries
      const joined = texts[i] + (texts[i + 1] ?? '') + (texts[i + 2] ?? '')
      const at = joined.indexOf(wanted)
      if (at >= 0 && at < texts[i].length && (bestAt < 0 || distance(i) < distance(bestAt))) bestAt = i
    }
    if (bestAt < 0) {
      const grams = pairs(wanted)
      let bestScore = MIN_OVERLAP
      for (let i = 0; i < texts.length; i += 1) {
        const inText = pairs(texts[i] + (texts[i + 1] ?? ''))
        let shared = 0
        for (const g of grams) if (inText.has(g)) shared += 1
        const score = shared / grams.size
        if (score > bestScore || (score === bestScore && bestAt >= 0 && distance(i) < distance(bestAt))) {
          bestScore = score
          bestAt = i
        }
      }
    }
    if (bestAt >= 0) best = transcript[bestAt]
  }
  known.found.set(key, best)
  return best
}
