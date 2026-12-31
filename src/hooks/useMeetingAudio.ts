import { useCallback, useEffect, useRef, useState } from 'react'
import type { AudioSegmentRecord } from '../types/meeting'

export const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const

export interface MeetingAudio {
  audioRef: React.RefObject<HTMLAudioElement | null>
  url: string | null
  segment: AudioSegmentRecord | undefined
  segments: AudioSegmentRecord[]
  playbackRate: number
  isPlaying: boolean
  /** Current playback position on the meeting timeline (in seconds), null while paused at 0. */
  currentMeetingSec: number | null
  select: (id: string) => void
  setPlaybackRate: (rate: number) => void
  seekBy: (deltaSec: number) => void
  /** False when no recording covers that moment. */
  jumpTo: (sec: number) => boolean
  onLoaded: () => void
  onTimeUpdate: () => void
  onPlayStateChange: (playing: boolean) => void
}

const covers = (seg: AudioSegmentRecord, sec: number) =>
  sec >= seg.offsetSec - 1 && sec <= seg.offsetSec + seg.durationSec + 1

/** Plays the recording that contains a given moment of the meeting, switching files when needed. */
export function useMeetingAudio(segments: AudioSegmentRecord[]): MeetingAudio {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [urlEntry, setUrlEntry] = useState<{ id: string; url: string } | null>(null)
  const [playbackRate, setPlaybackRateState] = useState<number>(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentMeetingSec, setCurrentMeetingSec] = useState<number | null>(null)
  const pendingSecRef = useRef<number | null>(null)

  const segment = segments.find((s) => s.id === selectedId) ?? segments[segments.length - 1]
  const blob = segment?.blob
  const segmentId = segment?.id

  useEffect(() => {
    if (!blob || !segmentId) return
    const next = URL.createObjectURL(blob)
    const raf = requestAnimationFrame(() => setUrlEntry({ id: segmentId, url: next }))
    return () => {
      cancelAnimationFrame(raf)
      URL.revokeObjectURL(next)
    }
    // The same recording keeps its URL even when the record object is replaced
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segmentId])

  const url = segmentId && urlEntry?.id === segmentId ? urlEntry.url : null

  const applyRate = useCallback((rate: number) => {
    setPlaybackRateState(rate)
    if (audioRef.current) audioRef.current.playbackRate = rate
  }, [])

  const play = useCallback(
    (sec: number) => {
      const audio = audioRef.current
      if (!audio) return
      audio.playbackRate = playbackRate
      audio.currentTime = Math.max(0, sec)
      audio.play().catch(() => {})
    },
    [playbackRate]
  )

  const seekBy = useCallback((deltaSec: number) => {
    const audio = audioRef.current
    if (!audio) return
    const max = Number.isFinite(audio.duration) ? audio.duration : Infinity
    audio.currentTime = Math.min(max, Math.max(0, audio.currentTime + deltaSec))
  }, [])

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
    [play, segment, segments]
  )

  const onLoaded = useCallback(() => {
    const audio = audioRef.current
    if (audio) audio.playbackRate = playbackRate
    if (pendingSecRef.current === null) return
    const sec = pendingSecRef.current
    pendingSecRef.current = null
    play(sec)
  }, [play, playbackRate])

  const onTimeUpdate = useCallback(() => {
    const audio = audioRef.current
    if (!audio || !segment) return
    const sec = Math.floor(segment.offsetSec + audio.currentTime)
    setCurrentMeetingSec((prev) => (prev === sec ? prev : sec))
  }, [segment])

  const onPlayStateChange = useCallback((playing: boolean) => {
    setIsPlaying(playing)
  }, [])

  return {
    audioRef,
    url,
    segment,
    segments,
    playbackRate,
    isPlaying,
    currentMeetingSec,
    select: setSelectedId,
    setPlaybackRate: applyRate,
    seekBy,
    jumpTo,
    onLoaded,
    onTimeUpdate,
    onPlayStateChange,
  }
}
