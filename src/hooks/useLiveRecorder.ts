import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { db } from '../db/database'
import { holdRecordingLock, recordingFileName } from '../services/recordingStore'
import type { AudioSegmentRecord, GlossaryTerm, SpeakerRole, TranscriptEntry } from '../types/meeting'
import { applyGlossaryCorrections, generateId, getBestRecorderMimeType } from '../utils/format'
import { type AudioWindow, createAudioWindower, createDownsampler, isSilentPcm } from '../utils/pcm'

interface SpeechRecognitionAlternativeLike {
  transcript: string
}

interface SpeechRecognitionResultLike {
  isFinal: boolean
  length: number
  [index: number]: SpeechRecognitionAlternativeLike
}

interface SpeechRecognitionEventLike {
  resultIndex: number
  results: {
    length: number
    [index: number]: SpeechRecognitionResultLike
  }
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

interface WindowWithSpeech extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike
  webkitSpeechRecognition?: new () => SpeechRecognitionLike
}

interface WakeLockSentinelLike {
  release: () => Promise<void>
}

/** Fixed when recording starts, so switching tabs or meetings cannot redirect the recording. */
export interface RecordingTarget {
  meetingId: string
  startOffsetSec: number
  recordingNo: number
}

export interface UseLiveRecorderOptions {
  glossary: GlossaryTerm[]
  speaker: string
  role: SpeakerRole
  /** Only spin up AudioWorklet PCM capture while live AI transcription is turned on. */
  liveAIEnabled: boolean
  /** Optional preferred microphone deviceId. */
  micDeviceId?: string
  /** Conference-room far-field mode disables aggressive AEC/NS so distant voices are kept. */
  farFieldMode?: boolean
  onTranscriptCommit: (meetingId: string, entry: TranscriptEntry) => void
  onSegmentSaved: (segment: AudioSegmentRecord) => void
  onDurationChange: (meetingId: string, totalSec: number) => void
  /** Consecutive pieces of the recording for live AI; startSec is a position in the meeting. */
  onAudioWindow: (meetingId: string, window: AudioWindow) => void
  onStopped: () => void
}

const DURATION_SAVE_INTERVAL_SEC = 15
const BACKUP_INTERVAL_MS = 5_000
// Browser captions can stop without any event; restart them after this much silence
const CAPTION_STALL_MS = 30_000
// Speech stays clear at this rate; the browser default was about 90 MB per hour
const AUDIO_BITS_PER_SECOND = 64_000

export function useLiveRecorder(options: UseLiveRecorderOptions) {
  const [recordingMeetingId, setRecordingMeetingId] = useState<string | null>(null)
  const [isPaused, setIsPaused] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [startOffsetSec, setStartOffsetSec] = useState(0)
  const [interimText, setInterimText] = useState('')
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)
  const [speechSupported] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const win = window as WindowWithSpeech
    return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition)
  })
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string>('')
  const [unsavedSegments, setUnsavedSegments] = useState<AudioSegmentRecord[]>([])

  const optionsRef = useRef(options)
  useLayoutEffect(() => {
    optionsRef.current = options
  })

  const targetRef = useRef<RecordingTarget | null>(null)
  const startingRef = useRef(false)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const captionEventAtRef = useRef(0)
  const pendingCaptionRef = useRef('')
  const audioCtxRef = useRef<AudioContext | null>(null)
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const pcmNodeRef = useRef<AudioWorkletNode | null>(null)
  const timerRef = useRef<number | null>(null)
  const flushWindowRef = useRef<() => void>(() => {})
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null)

  const recordingActiveRef = useRef(false)
  const pausedRef = useRef(false)
  // Wall-clock based, so throttled background timers cannot make the timeline drift
  const accumulatedMsRef = useRef(0)
  const resumedAtRef = useRef(0)
  const lastDurationSaveRef = useRef(0)
  const unsavedRef = useRef<AudioSegmentRecord[]>([])

  const getElapsedSec = useCallback(() => {
    const running = recordingActiveRef.current && !pausedRef.current
    const ms = accumulatedMsRef.current + (running ? performance.now() - resumedAtRef.current : 0)
    return Math.floor(ms / 1000)
  }, [])

  const persistSegment = useCallback(async (seg: AudioSegmentRecord) => {
    const queue = [...unsavedRef.current, seg]
    const failed: AudioSegmentRecord[] = []
    for (const item of queue) {
      try {
        await db.audioSegments.put(item)
        optionsRef.current.onSegmentSaved(item)
      } catch {
        failed.push(item)
      }
    }
    // Another segment may have been queued while this one was being written
    const handled = new Set(queue.map((item) => item.id))
    unsavedRef.current = [...failed, ...unsavedRef.current.filter((item) => !handled.has(item.id))]
    setUnsavedSegments(unsavedRef.current)
    return !failed.includes(seg)
  }, [])

  /** One MediaRecorder from start to stop, so the meeting ends up as a single file. */
  const startContinuousRecorder = useCallback(
    (stream: MediaStream) => {
      const target = targetRef.current
      if (typeof MediaRecorder === 'undefined' || !target) return
      const requestedType = getBestRecorderMimeType()
      const recorder = new MediaRecorder(stream, {
        ...(requestedType ? { mimeType: requestedType } : {}),
        audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      })
      const mimeType = (requestedType || recorder.mimeType || 'audio/webm').split(';')[0]
      const recordingId = generateId('rec')
      const createdAt = Date.now()
      const releaseLock = holdRecordingLock(recordingId)
      const chunks: Blob[] = []
      const inFlightBackups = new Set<Promise<unknown>>()
      let endSec: number | null = null

      recorder.ondataavailable = (ev) => {
        if (!ev.data?.size) return
        chunks.push(ev.data)
        const task = db.recordingChunks
          .add({
            recordingId,
            meetingId: target.meetingId,
            seq: chunks.length,
            offsetSec: target.startOffsetSec,
            elapsedSec: endSec ?? getElapsedSec(),
            mimeType,
            createdAt,
            blob: ev.data,
          })
          .catch(() => {
            if (endSec === null) {
              setStatusMessage('錄音仍在進行，但瀏覽器空間不足、無法即時備份。請勿關閉此頁，結束後立即下載錄音。')
            }
          })
        inFlightBackups.add(task)
        void task.finally(() => inFlightBackups.delete(task))
      }

      recorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: mimeType })
          chunks.length = 0
          if (blob.size >= 256) {
            const stored = await persistSegment({
              id: recordingId,
              meetingId: target.meetingId,
              fileName: recordingFileName(target.recordingNo, mimeType),
              mimeType,
              sizeBytes: blob.size,
              durationSec: Math.max(1, endSec ?? getElapsedSec()),
              offsetSec: target.startOffsetSec,
              createdAt,
              source: 'live-recording',
              blob,
            })
            if (!stored) return
          }
          await Promise.allSettled([...inFlightBackups])
          await db.recordingChunks.where('recordingId').equals(recordingId).delete().catch(() => {})
        } finally {
          releaseLock()
        }
      }

      // Measured when stop() is called: onstop fires later, possibly after a new recording began
      const originalStop = recorder.stop.bind(recorder)
      recorder.stop = () => {
        endSec = getElapsedSec()
        originalStop()
      }

      recorder.start(BACKUP_INTERVAL_MS)
      recorderRef.current = recorder
    },
    [getElapsedSec, persistSegment]
  )

  const detachPcmCapture = useCallback(() => {
    flushWindowRef.current = () => {}
    if (pcmNodeRef.current) {
      try {
        pcmNodeRef.current.port.onmessage = null
        pcmNodeRef.current.disconnect()
      } catch {
        // ignore
      }
      pcmNodeRef.current = null
    }
  }, [])

  const startPcmCapture = useCallback(
    async (ctx: AudioContext, source: MediaStreamAudioSourceNode, target: RecordingTarget) => {
      if (!ctx.audioWorklet || pcmNodeRef.current) return
      await ctx.audioWorklet.addModule('./pcm-capture.js')
      if (audioCtxRef.current !== ctx || !optionsRef.current.liveAIEnabled || pcmNodeRef.current) return
      const node = new AudioWorkletNode(ctx, 'pcm-capture', { channelCount: 1, channelCountMode: 'explicit' })
      const downsample = createDownsampler(ctx.sampleRate)
      const windower = createAudioWindower((w) => {
        // Skip silent windows so API quota is not wasted and silence does not trigger hallucinations
        if (isSilentPcm(w.samples)) return
        optionsRef.current.onAudioWindow(target.meetingId, {
          ...w,
          startSec: target.startOffsetSec + w.startSec,
          endSec: target.startOffsetSec + w.endSec,
        })
      })
      node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
        if (audioCtxRef.current !== ctx || pausedRef.current) return
        windower.push(downsample(ev.data), getElapsedSec())
      }
      flushWindowRef.current = () => windower.flush(getElapsedSec())
      source.connect(node)
      // The node outputs silence; browsers only run nodes that lead to the destination
      node.connect(ctx.destination)
      pcmNodeRef.current = node
    },
    [getElapsedSec]
  )

  // Dynamically attach/detach AudioWorklet when user toggles liveAI mid-recording
  useEffect(() => {
    if (!recordingMeetingId) return
    const ctx = audioCtxRef.current
    const source = audioSourceRef.current
    const target = targetRef.current
    if (options.liveAIEnabled && ctx && source && target) {
      startPcmCapture(ctx, source, target).catch(() => {})
    } else if (!options.liveAIEnabled) {
      detachPcmCapture()
    }
  }, [options.liveAIEnabled, recordingMeetingId, startPcmCapture, detachPcmCapture])

  const startSpeechRecognition = useCallback(() => {
    const win = window as WindowWithSpeech
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition
    const target = targetRef.current
    if (!Ctor || !target) return
    let blocked = false

    const commit = (rawText: string) =>
      optionsRef.current.onTranscriptCommit(target.meetingId, {
        id: generateId('tr'),
        timestampSec: target.startOffsetSec + getElapsedSec(),
        speaker: optionsRef.current.speaker || '審查委員',
        role: optionsRef.current.role || '審查委員',
        text: applyGlossaryCorrections(rawText, optionsRef.current.glossary),
        source: 'web-speech',
        isRefined: false,
      })
    // Text the engine showed but never finalised would otherwise vanish from the screen
    const commitPending = () => {
      if (pendingCaptionRef.current) commit(pendingCaptionRef.current)
      pendingCaptionRef.current = ''
      setInterimText('')
    }
    commitPending()
    captionEventAtRef.current = performance.now()

    try {
      const recognition = new Ctor()
      recognition.continuous = true
      recognition.interimResults = true
      recognition.lang = 'zh-TW'

      recognition.onresult = (event) => {
        captionEventAtRef.current = performance.now()
        let interim = ''
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i]
          const rawText = result[0]?.transcript?.trim() || ''
          if (!rawText) continue
          if (result.isFinal) {
            commit(rawText)
          } else {
            interim += rawText
          }
        }
        pendingCaptionRef.current = interim
        setInterimText(interim)
      }

      recognition.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          blocked = true
          captionEventAtRef.current = Infinity
          setStatusMessage('即時語音字幕權限受限，但背景錄音仍正常運作中。')
        }
      }

      recognition.onend = () => {
        commitPending()
        if (!blocked && recordingActiveRef.current && !pausedRef.current) {
          setTimeout(() => {
            if (recognitionRef.current === recognition && recordingActiveRef.current && !pausedRef.current) {
              try {
                recognition.start()
              } catch {
                // The stall check starts a fresh engine
              }
            }
          }, 250)
        }
      }

      recognition.start()
      recognitionRef.current = recognition
    } catch {
      setStatusMessage('目前瀏覽器不支援免費即時字幕，錄音仍正常進行。')
    }
  }, [getElapsedSec])

  const requestWakeLock = useCallback(() => {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
    }
    nav.wakeLock
      ?.request('screen')
      .then((sentinel) => {
        if (recordingActiveRef.current) wakeLockRef.current = sentinel
        else sentinel.release().catch(() => {})
      })
      .catch(() => {})
  }, [])

  const stopAllMedia = useCallback(() => {
    const wasRecording = recordingActiveRef.current
    if (wasRecording && !pausedRef.current) flushWindowRef.current()
    detachPcmCapture()
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop()
      } catch {
        // ignore
      }
    }
    recorderRef.current = null

    if (recordingActiveRef.current && targetRef.current) {
      const { meetingId, startOffsetSec: offset } = targetRef.current
      optionsRef.current.onDurationChange(meetingId, offset + getElapsedSec())
    }
    recordingActiveRef.current = false
    pausedRef.current = false

    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null
        recognitionRef.current.stop()
      } catch {
        // ignore
      }
      recognitionRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null
        t.stop()
      })
      streamRef.current = null
    }
    audioSourceRef.current = null
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {})
      wakeLockRef.current = null
    }

    setAnalyser(null)
    pendingCaptionRef.current = ''
    setInterimText('')
    setStatusMessage('')
    setRecordingMeetingId(null)
    setIsPaused(false)
    if (wasRecording) optionsRef.current.onStopped()
  }, [detachPcmCapture, getElapsedSec])

  const startRecording = useCallback(async (target: RecordingTarget) => {
    if (recordingActiveRef.current || startingRef.current) return
    setErrorMessage('')
    setStatusMessage('')

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMessage('無法存取麥克風：請確認在 HTTPS 網址或 localhost 環境中開啟，並允許麥克風權限。')
      return
    }

    startingRef.current = true
    try {
      const { micDeviceId, farFieldMode, liveAIEnabled } = optionsRef.current
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: !farFieldMode,
        noiseSuppression: !farFieldMode,
        autoGainControl: true,
        ...(micDeviceId ? { deviceId: { ideal: micDeviceId } } : {}),
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
      streamRef.current = stream
      targetRef.current = target
      accumulatedMsRef.current = 0
      resumedAtRef.current = performance.now()
      lastDurationSaveRef.current = 0
      recordingActiveRef.current = true
      pausedRef.current = false
      setElapsedSec(0)
      setStartOffsetSec(target.startOffsetSec)
      setRecordingMeetingId(target.meetingId)
      setIsPaused(false)

      // Ask the browser not to evict recordings when the device runs low on space
      navigator.storage?.persist?.().catch(() => {})
      requestWakeLock()

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (!recordingActiveRef.current) return
          stopAllMedia()
          setErrorMessage('麥克風已中斷（可能是來電、拔除裝置或權限變更），已停止錄音並儲存先前內容。請重新開始錄音。')
        }
      }

      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioContextCtor) {
        const ctx = new AudioContextCtor()
        const node = ctx.createAnalyser()
        node.fftSize = 256
        const source = ctx.createMediaStreamSource(stream)
        source.connect(node)
        audioCtxRef.current = ctx
        audioSourceRef.current = source
        // Calls or other apps can suspend audio processing in the middle of a recording
        ctx.onstatechange = () => {
          if (ctx.state !== 'running' && audioCtxRef.current === ctx) ctx.resume().catch(() => {})
        }
        setAnalyser(node)
        // Only start AudioWorklet PCM capture when live AI is actually enabled
        if (liveAIEnabled) startPcmCapture(ctx, source, target).catch(() => {})
      }

      startContinuousRecorder(stream)
      startSpeechRecognition()

      timerRef.current = window.setInterval(() => {
        if (pausedRef.current) return
        const elapsed = getElapsedSec()
        setElapsedSec(elapsed)
        if (recognitionRef.current && performance.now() - captionEventAtRef.current > CAPTION_STALL_MS) {
          const stalled = recognitionRef.current
          stalled.onresult = null
          stalled.onerror = null
          stalled.onend = null
          try {
            stalled.stop()
          } catch {
            // Already ended
          }
          startSpeechRecognition()
        }
        if (elapsed - lastDurationSaveRef.current >= DURATION_SAVE_INTERVAL_SEC) {
          lastDurationSaveRef.current = elapsed
          optionsRef.current.onDurationChange(target.meetingId, target.startOffsetSec + elapsed)
        }
      }, 1000)

      setStatusMessage(
        speechSupported
          ? `錄音中${farFieldMode ? '（會議室遠場模式）' : ''}：整場會議會存成一個檔案，並每 5 秒自動備份。可切換到其他分頁或會議，錄音不會中斷。`
          : `錄音中${farFieldMode ? '（會議室遠場模式）' : ''}：整場會議會存成一個檔案，並每 5 秒自動備份（此瀏覽器無內建字幕，可開啟 AI 即時轉譯）`
      )
    } catch (err) {
      stopAllMedia()
      const msg = err instanceof Error ? err.message : '未知錯誤'
      setErrorMessage(`無法啟動麥克風錄音：${msg}`)
    } finally {
      startingRef.current = false
    }
  }, [getElapsedSec, requestWakeLock, speechSupported, startContinuousRecorder, startPcmCapture, startSpeechRecognition, stopAllMedia])

  const togglePause = useCallback(() => {
    if (!recordingActiveRef.current) return
    if (!pausedRef.current) {
      flushWindowRef.current()
      accumulatedMsRef.current += performance.now() - resumedAtRef.current
      pausedRef.current = true
      setIsPaused(true)
      if (recorderRef.current?.state === 'recording') {
        recorderRef.current.pause()
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop()
        } catch {
          // ignore
        }
        recognitionRef.current = null
      }
      setStatusMessage('錄音已暫停（點擊繼續即可銜接）')
    } else {
      resumedAtRef.current = performance.now()
      pausedRef.current = false
      setIsPaused(false)
      if (recorderRef.current?.state === 'paused') {
        recorderRef.current.resume()
      }
      startSpeechRecognition()
      setStatusMessage('已恢復錄音與即時轉譯')
    }
  }, [startSpeechRecognition])

  useEffect(() => {
    return () => {
      stopAllMedia()
    }
  }, [stopAllMedia])

  const isRecording = recordingMeetingId !== null

  useEffect(() => {
    if (!isRecording && unsavedSegments.length === 0) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isRecording, unsavedSegments.length])

  // The browser drops the wake lock whenever the page is hidden
  useEffect(() => {
    if (!isRecording) return
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      requestWakeLock()
      audioCtxRef.current?.resume().catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [isRecording, requestWakeLock])

  const downloadUnsaved = useCallback(() => {
    for (const seg of unsavedRef.current) {
      const url = URL.createObjectURL(seg.blob)
      const a = document.createElement('a')
      a.href = url
      a.download = seg.fileName
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }
  }, [])

  return {
    isRecording,
    recordingMeetingId,
    isPaused,
    elapsedSec,
    positionSec: startOffsetSec + elapsedSec,
    interimText,
    analyser,
    speechSupported,
    statusMessage,
    errorMessage,
    unsavedSegments,
    downloadUnsaved,
    startRecording,
    togglePause,
    stopRecording: stopAllMedia,
  }
}

export type LiveRecorder = ReturnType<typeof useLiveRecorder>
