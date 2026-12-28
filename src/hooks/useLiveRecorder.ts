import { useCallback, useEffect, useRef, useState } from 'react'
import { db } from '../db/database'
import type { AudioSegmentRecord, GlossaryTerm, SpeakerRole, TranscriptEntry } from '../types/meeting'
import { applyGlossaryCorrections, generateId, getBestRecorderMimeType } from '../utils/format'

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

export interface UseLiveRecorderOptions {
  meetingId: string
  initialOffsetSec: number
  glossary: GlossaryTerm[]
  defaultSpeaker: string
  defaultRole: SpeakerRole
  onTranscriptCommit: (entry: TranscriptEntry) => void
  onSegmentSaved: (segment: AudioSegmentRecord) => void
  onDurationTick: (totalSec: number) => void
}

export function useLiveRecorder(options: UseLiveRecorderOptions) {
  const [isRecording, setIsRecording] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [interimText, setInterimText] = useState('')
  const [audioLevel, setAudioLevel] = useState(0)
  const [speechSupported, setSpeechSupported] = useState(true)
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string>('')

  const optionsRef = useRef(options)
  optionsRef.current = options

  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const rafRef = useRef<number | null>(null)
  const timerRef = useRef<number | null>(null)
  const chunkRotateTimerRef = useRef<number | null>(null)
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null)

  const recordingActiveRef = useRef(false)
  const pausedRef = useRef(false)
  const elapsedRef = useRef(0)
  const chunkStartOffsetRef = useRef(0)
  const chunkIndexRef = useRef(1)
  const mimeTypeRef = useRef('')

  useEffect(() => {
    const win = window as WindowWithSpeech
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition
    setSpeechSupported(Boolean(Ctor))
  }, [])

  const saveChunkBlob = useCallback(async (chunks: Blob[], startOffset: number, durationSec: number) => {
    if (!chunks.length) return
    const type = mimeTypeRef.current || chunks[0].type || 'audio/webm'
    const blob = new Blob(chunks, { type })
    if (blob.size < 256) return

    const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'
    const seg: AudioSegmentRecord = {
      id: generateId('seg'),
      meetingId: optionsRef.current.meetingId,
      fileName: `現場錄音分段_${String(chunkIndexRef.current).padStart(2, '0')}.${ext}`,
      mimeType: type.split(';')[0],
      sizeBytes: blob.size,
      durationSec: Math.max(1, durationSec),
      offsetSec: startOffset,
      createdAt: Date.now(),
      source: 'live-chunk',
      blob,
    }
    chunkIndexRef.current += 1
    await db.audioSegments.put(seg)
    optionsRef.current.onSegmentSaved(seg)
  }, [])

  const startRecorderSegment = useCallback(
    (stream: MediaStream) => {
      if (typeof MediaRecorder === 'undefined') return
      const mimeType = getBestRecorderMimeType()
      mimeTypeRef.current = mimeType

      const chunks: Blob[] = []
      const segStartElapsed = elapsedRef.current
      const startOffset = optionsRef.current.initialOffsetSec + segStartElapsed
      chunkStartOffsetRef.current = startOffset

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream)

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data)
        }
      }

      recorder.onstop = () => {
        const segDur = Math.max(1, elapsedRef.current - segStartElapsed)
        void saveChunkBlob(chunks, startOffset, segDur)
      }

      recorder.start(1000)
      recorderRef.current = recorder
    },
    [saveChunkBlob]
  )

  const startSpeechRecognition = useCallback(() => {
    const win = window as WindowWithSpeech
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition
    if (!Ctor) return

    try {
      const recognition = new Ctor()
      recognition.continuous = true
      recognition.interimResults = true
      recognition.lang = 'zh-TW'

      recognition.onresult = (event) => {
        let interim = ''
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i]
          const rawText = result[0]?.transcript?.trim() || ''
          if (!rawText) continue
          if (result.isFinal) {
            const corrected = applyGlossaryCorrections(rawText, optionsRef.current.glossary)
            const entry: TranscriptEntry = {
              id: generateId('tr'),
              timestampSec: optionsRef.current.initialOffsetSec + elapsedRef.current,
              speaker: optionsRef.current.defaultSpeaker || '審查委員',
              role: optionsRef.current.defaultRole || '審查委員',
              text: corrected,
              source: 'web-speech',
              isRefined: false,
            }
            optionsRef.current.onTranscriptCommit(entry)
          } else {
            interim += rawText
          }
        }
        setInterimText(interim)
      }

      recognition.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setStatusMessage('即時語音字幕權限受限，但背景錄音仍正常運作中。')
        }
      }

      recognition.onend = () => {
        setInterimText('')
        if (recordingActiveRef.current && !pausedRef.current) {
          setTimeout(() => {
            if (recordingActiveRef.current && !pausedRef.current) {
              try {
                recognition.start()
              } catch {
                // Ignore rapid restart race
              }
            }
          }, 250)
        }
      }

      recognition.start()
      recognitionRef.current = recognition
    } catch {
      setStatusMessage('目前瀏覽器不支援免費即時字幕，已啟用純錄音分段保護模式。')
    }
  }, [])

  const stopAllMedia = useCallback(() => {
    recordingActiveRef.current = false
    pausedRef.current = false

    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (chunkRotateTimerRef.current) {
      window.clearInterval(chunkRotateTimerRef.current)
      chunkRotateTimerRef.current = null
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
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
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop()
      } catch {
        // ignore
      }
    }
    recorderRef.current = null

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    analyserRef.current = null
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {})
      wakeLockRef.current = null
    }

    setAudioLevel(0)
    setInterimText('')
    setIsRecording(false)
    setIsPaused(false)
  }, [])

  const startRecording = useCallback(async () => {
    setErrorMessage('')
    setStatusMessage('')

    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMessage('無法存取麥克風：請確認在 HTTPS 網址或 localhost 環境中開啟，並允許麥克風權限。')
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
      recordingActiveRef.current = true
      pausedRef.current = false
      elapsedRef.current = 0
      setElapsedSec(0)
      setIsRecording(true)
      setIsPaused(false)

      // Request screen wake lock so mobile devices stay awake during long reviews
      const navWithWakeLock = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
      }
      if (navWithWakeLock.wakeLock) {
        navWithWakeLock.wakeLock
          .request('screen')
          .then((sentinel) => {
            wakeLockRef.current = sentinel
          })
          .catch(() => {})
      }

      // Live audio level meter
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (AudioContextCtor) {
        const ctx = new AudioContextCtor()
        const source = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        source.connect(analyser)
        audioCtxRef.current = ctx
        analyserRef.current = analyser

        const dataArray = new Uint8Array(analyser.frequencyBinCount)
        const loop = () => {
          if (!recordingActiveRef.current) return
          if (!pausedRef.current && analyserRef.current) {
            analyserRef.current.getByteTimeDomainData(dataArray)
            let sum = 0
            for (let i = 0; i < dataArray.length; i += 1) {
              const v = (dataArray[i] - 128) / 128
              sum += v * v
            }
            const rms = Math.sqrt(sum / dataArray.length)
            setAudioLevel(Math.min(1, rms * 4.5))
          } else {
            setAudioLevel(0)
          }
          rafRef.current = requestAnimationFrame(loop)
        }
        rafRef.current = requestAnimationFrame(loop)
      }

      startRecorderSegment(stream)
      startSpeechRecognition()

      timerRef.current = window.setInterval(() => {
        if (!pausedRef.current) {
          elapsedRef.current += 1
          setElapsedSec(elapsedRef.current)
          optionsRef.current.onDurationTick(optionsRef.current.initialOffsetSec + elapsedRef.current)
        }
      }, 1000)

      // Rotate and persist audio chunk to IndexedDB every 60 seconds for crash safety
      chunkRotateTimerRef.current = window.setInterval(() => {
        if (!pausedRef.current && recorderRef.current && recorderRef.current.state === 'recording' && streamRef.current) {
          recorderRef.current.stop()
          startRecorderSegment(streamRef.current)
        }
      }, 60_000)

      setStatusMessage(
        speechSupported
          ? '錄音中：免費即時字幕＋每分鐘本地自動分段備份已啟動'
          : '錄音中：已啟動每分鐘本地自動分段備份（此瀏覽器無內建免費字幕，可隨時用 AI 轉譯音檔）'
      )
    } catch (err) {
      stopAllMedia()
      const msg = err instanceof Error ? err.message : '未知錯誤'
      setErrorMessage(`無法啟動麥克風錄音：${msg}`)
    }
  }, [speechSupported, startRecorderSegment, startSpeechRecognition, stopAllMedia])

  const togglePause = useCallback(() => {
    if (!recordingActiveRef.current) return
    if (!pausedRef.current) {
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
      }
      setStatusMessage('錄音已暫停（點擊繼續即可銜接）')
    } else {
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

  return {
    isRecording,
    isPaused,
    elapsedSec,
    interimText,
    audioLevel,
    speechSupported,
    statusMessage,
    errorMessage,
    startRecording,
    togglePause,
    stopRecording: stopAllMedia,
  }
}
