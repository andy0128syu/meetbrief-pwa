import type { Meeting, SpeakerRole } from '../types/meeting'

export interface SpeakerMerge {
  from: string[]
  to: string
  reason: string
}

/** Renames speakers throughout a meeting; names mapped to the same target become one person. */
export function renameSpeakers(meeting: Meeting, names: Map<string, string>, roles?: Map<string, SpeakerRole>): Meeting {
  const rename = (name: string) => names.get(name.trim()) ?? name
  return {
    ...meeting,
    transcript: meeting.transcript.map((t) => {
      const speaker = rename(t.speaker)
      return speaker === t.speaker ? t : { ...t, speaker, role: roles?.get(speaker) ?? t.role }
    }),
    questions: meeting.questions.map((q) => {
      const speaker = rename(q.speaker)
      return speaker === q.speaker ? q : { ...q, speaker }
    }),
    updatedAt: Date.now(),
  }
}

/** Enough to undo a merge, which otherwise cannot be told apart again. */
export function speakerSnapshot(meeting: Meeting): (current: Meeting) => Meeting {
  const entries = new Map(meeting.transcript.map((t) => [t.id, { speaker: t.speaker, role: t.role }]))
  const questions = new Map(meeting.questions.map((q) => [q.id, q.speaker]))
  return (current) => ({
    ...current,
    transcript: current.transcript.map((t) => ({ ...t, ...entries.get(t.id) })),
    questions: current.questions.map((q) => ({ ...q, speaker: questions.get(q.id) ?? q.speaker })),
    updatedAt: Date.now(),
  })
}
