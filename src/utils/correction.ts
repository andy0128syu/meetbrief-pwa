import type { GlossaryTerm, Meeting } from '../types/meeting'
import { applyGlossaryCorrections } from './format'

const MIN_ALIAS = 3
const MAX_TERM = 16

/**
 * Turns an edit into a reusable "wrong → right" pair. Null when the edit is a
 * rewrite, an insertion or punctuation rather than one misheard term.
 */
export function suggestCorrection(before: string, after: string): { wrong: string; right: string } | null {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1
  let end = 0
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) end += 1
  let from = start
  let toBefore = before.length - end
  let toAfter = after.length - end
  const isWord = (c: string | undefined) => Boolean(c && /[\p{L}\p{N}]/u.test(c))
  const changed = before.slice(from, toBefore) + after.slice(from, toAfter)
  if (!changed || ![...changed].every(isWord)) return null

  // A single replaced character would match far too much, so take in its neighbours
  while (toBefore - from < MIN_ALIAS || toAfter - from < 2) {
    if (isWord(before[toBefore])) {
      toBefore += 1
      toAfter += 1
    } else if (isWord(before[from - 1])) from -= 1
    else break
  }
  const wrong = before.slice(from, toBefore)
  const right = after.slice(from, toAfter)
  if (wrong.length < 2 || !right || wrong.length > MAX_TERM || right.length > MAX_TERM) return null
  return { wrong, right }
}

/** Applies one correction everywhere in a meeting (transcript, questions, reviewer inquiries, and summary). */
export function correctMeeting(meeting: Meeting, wrong: string, right: string): Meeting {
  const term: GlossaryTerm[] = [{ id: 'fix', term: right, aliases: [wrong], category: '' }]
  const fix = (text: string) => applyGlossaryCorrections(text, term)
  const decisionQuotes = meeting.summary.decisionQuotes
    ? Object.fromEntries(
        Object.entries(meeting.summary.decisionQuotes).map(([k, v]) => [fix(k), fix(v)])
      )
    : undefined

  return {
    ...meeting,
    transcript: meeting.transcript.map((t) => ({ ...t, text: fix(t.text) })),
    questions: meeting.questions.map((q) => ({
      ...q,
      questionText: fix(q.questionText),
      spokenReplyDraft: fix(q.spokenReplyDraft),
      formalResponse: fix(q.formalResponse),
      ...(q.sourceQuote ? { sourceQuote: fix(q.sourceQuote) } : {}),
    })),
    ...(meeting.reviewerInquiries
      ? {
          reviewerInquiries: meeting.reviewerInquiries.map((ri) => ({
            ...ri,
            evidenceGap: fix(ri.evidenceGap),
            questionDraft: fix(ri.questionDraft),
            formalComment: fix(ri.formalComment),
            presenterReply: fix(ri.presenterReply),
          })),
        }
      : {}),
    summary: {
      ...meeting.summary,
      executiveSummary: fix(meeting.summary.executiveSummary),
      keyDecisions: meeting.summary.keyDecisions.map(fix),
      ...(decisionQuotes ? { decisionQuotes } : {}),
      policyHighlights: meeting.summary.policyHighlights.map(fix),
      actionItems: meeting.summary.actionItems.map((a) => ({ ...a, task: fix(a.task) })),
    },
    updatedAt: Date.now(),
  }
}

export function countOccurrences(meeting: Meeting, wrong: string): number {
  return wrong ? meeting.transcript.reduce((n, t) => n + t.text.split(wrong).length - 1, 0) : 0
}
