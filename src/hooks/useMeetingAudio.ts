import { useCallback, useEffect, useRef, useState } from 'react'
import type { AudioSegmentRecord } from '../types/meeting'

export interface MeetingAudio {
  audioRef: React.RefObject<HTMLAudioElement | null>
  url: string | null
  segment: AudioSegmentRecord | undefined
  segments: AudioSegmentRecord[]
  select: (id: string) => void
  /** False when no recording covers that moment. */
  jumpTo: (sec: number) => boolean
  onLoaded: () => void
}

const covers = (seg: AudioSegmentRecord, sec: number) => sec >= seg.offsetSec - 1 && sec <= seg.offsetSec + seg.durationSec + 1

/** Plays the recording that contains a given moment of the meeting, switching files when needed. */
export function useMeetingAudio(segments: AudioSegmentRecord[]): MeetingAudio {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const pendingSecRef = useRef<number | null>(null)
  const segment = segments.find((s) => s.id === selectedId) ?? segments[segments.length - 1]

  const blob = segment?.blob
  const segmentId = segment?.id
  useEffect(() => {
    if (!blob) {
      setUrl(null)
      return
    }
    const next = URL.createObjectURL(blob)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
    // The same recording keeps its URL even when the record object is replaced
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segmentId])

  const play = (sec: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = Math.max(0, sec)
    audio.play().catch(() => {})
  }

  const jumpTo = useCallback(
    (sec: number) => {
      const target = segment && covers(segment, sec) ? segment : [...segments].reverse().find((s) => covers(s, sec))
      if (!target) return false
      if (target.id === segment?.id && (audioRef.current?.readyState ?? 0) > 0) play(sec - target.offsetSec)
      else {
        pendingSecRef.current = sec - target.offsetSec
        setSelectedId(target.id)
        audioRef.current?.load()
      }
      return true
    },
    [segment, segments]
  )

  const onLoaded = useCallback(() => {
    if (pendingSecRef.current === null) return
    const sec = pendingSecRef.current
    pendingSecRef.current = null
    play(sec)
  }, [])

  return { audioRef, url, segment, segments, select: setSelectedId, jumpTo, onLoaded }
}
