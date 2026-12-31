import type { CommitteeQuestion, ReviewerInquiry } from '../types/meeting'

const normalize = (text: string) =>
  text.toLowerCase().replace(/[\s，。、；：「」『』（）()！？!?,.:;…—-]/g, '')

function bigrams(text: string): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i < text.length - 1; i += 1) out.add(text.slice(i, i + 2))
  return out
}

export function textSimilarity(a: string, b: string): number {
  const na = normalize(a)
  const nb = normalize(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length >= 10 && nb.length >= 10 && (na.includes(nb) || nb.includes(na))) return 0.9
  const ga = bigrams(na)
  const gb = bigrams(nb)
  if (!ga.size || !gb.size) return 0
  let shared = 0
  for (const g of ga) if (gb.has(g)) shared += 1
  return shared / (ga.size + gb.size - shared)
}

/** Filters out incoming committee questions that duplicate existing ones (by text similarity). */
export function dedupeQuestions(
  existing: CommitteeQuestion[],
  incoming: CommitteeQuestion[],
  threshold = 0.62
): CommitteeQuestion[] {
  const kept: CommitteeQuestion[] = []
  const pool = [...existing]
  for (const cand of incoming) {
    const text = cand.questionText.trim()
    if (!text) continue
    const duplicate = pool.some((e) => textSimilarity(e.questionText, text) >= threshold)
    if (duplicate) continue
    pool.push(cand)
    kept.push(cand)
  }
  return kept
}

/** Filters out incoming reviewer inquiries that duplicate existing ones. */
export function dedupeReviewerInquiries(
  existing: ReviewerInquiry[],
  incoming: ReviewerInquiry[],
  threshold = 0.62
): ReviewerInquiry[] {
  const kept: ReviewerInquiry[] = []
  const pool = [...existing]
  for (const cand of incoming) {
    const text = (cand.formalComment || cand.questionDraft || cand.evidenceGap).trim()
    if (!text) continue
    const duplicate = pool.some(
      (e) => textSimilarity(e.formalComment || e.questionDraft || e.evidenceGap, text) >= threshold
    )
    if (duplicate) continue
    pool.push(cand)
    kept.push(cand)
  }
  return kept
}
