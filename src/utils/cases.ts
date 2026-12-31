import type { CaseFollowUp, Meeting } from '../types/meeting'

/** Same project code, ignoring spacing, width and letter case. */
export function caseKey(projectCode: string): string {
  return projectCode.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

export function meetingsOfCase(meetings: Meeting[], projectCode: string): Meeting[] {
  const key = caseKey(projectCode)
  if (!key) return []
  return meetings
    .filter((m) => caseKey(m.projectCode) === key)
    .sort((a, b) => a.dateStr.localeCompare(b.dateStr) || a.createdAt - b.createdAt)
}

export interface CaseItem {
  id: string
  kind: 'question' | 'inquiry'
  meetingId: string
  meetingTitle: string
  dateStr: string
  orderNo: number
  speaker: string
  opinion: string
  /** What was promised or answered last time. */
  response: string
  revisedPage: string
  closed: boolean
  followUps: CaseFollowUp[]
}

/** Every opinion in the case. Answering one in the meeting does not close it; a person does. */
export function caseItems(meetings: Meeting[]): CaseItem[] {
  return meetings.flatMap((m) => {
    const base = { meetingId: m.id, meetingTitle: m.title, dateStr: m.dateStr }
    return [
      ...m.questions
        .filter((q) => q.questionText.trim())
        .map((q) => ({
          ...base,
          id: q.id,
          kind: 'question' as const,
          orderNo: q.orderNo,
          speaker: q.speaker,
          opinion: q.questionText,
          response: q.formalResponse,
          revisedPage: q.revisedPage,
          closed: Boolean(q.closed),
          followUps: q.followUps || [],
        })),
      ...(m.reviewerInquiries || [])
        .filter((r) => (r.formalComment || r.questionDraft).trim())
        .map((r) => ({
          ...base,
          id: r.id,
          kind: 'inquiry' as const,
          orderNo: r.orderNo,
          speaker: '本委員',
          opinion: r.formalComment || r.questionDraft,
          response: r.presenterReply,
          revisedPage: '',
          closed: Boolean(r.closed),
          followUps: r.followUps || [],
        })),
    ]
  })
}

export function patchCaseItem(
  meeting: Meeting,
  item: Pick<CaseItem, 'id' | 'kind'>,
  patch: { closed?: boolean; followUps?: CaseFollowUp[] }
): Meeting {
  const apply = <T extends { id: string }>(list: T[]) => list.map((x) => (x.id === item.id ? { ...x, ...patch } : x))
  return {
    ...meeting,
    ...(item.kind === 'question'
      ? { questions: apply(meeting.questions) }
      : { reviewerInquiries: apply(meeting.reviewerInquiries || []) }),
    updatedAt: Date.now(),
  }
}
