import { Mic, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LiveRecorder } from '../hooks/useLiveRecorder'
import { formatTimecode } from '../utils/format'

const BAR_WEIGHTS = [0.4, 0.75, 1, 0.85, 0.55]

/** Owns its animation loop so the level meter does not re-render the whole app. */
export function LevelMeter({ analyser, paused }: { analyser: AnalyserNode | null; paused: boolean }) {
  const [level, setLevel] = useState(0)

  useEffect(() => {
    if (!analyser || paused) return
    const data = new Uint8Array(analyser.frequencyBinCount)
    let raf = 0
    const loop = () => {
      analyser.getByteTimeDomainData(data)
      let sum = 0
      for (const value of data) sum += ((value - 128) / 128) ** 2
      setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4.5))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [analyser, paused])

  return (
    <div className="level-meter" aria-hidden="true">
      {BAR_WEIGHTS.map((w) => (
        <span
          key={w}
          className="level-bar"
          style={{ height: `${Math.max(4, Math.round(4 + (paused ? 0 : level) * w * 18))}px` }}
        />
      ))}
    </div>
  )
}

interface RecordingBarProps {
  recorder: LiveRecorder
  meetingTitle: string
  onReturn: () => void
}

/** Shown wherever the full recorder controls of the recording meeting are not on screen. */
export function RecordingBar({ recorder, meetingTitle, onReturn }: RecordingBarProps) {
  return (
    <div className="recording-bar" role="status" id="recording-bar">
      <span className={recorder.isPaused ? undefined : 'rec-dot'} />
      <span className="recording-bar-title">
        {recorder.isPaused ? '錄音已暫停' : '錄音中'}：{meetingTitle}
      </span>
      <span className="record-timer" aria-live="off">{formatTimecode(recorder.elapsedSec)}</span>
      <button type="button" className="btn btn-secondary btn-xs" onClick={onReturn}>
        <Mic size={12} />
        回到錄音
      </button>
      <button type="button" className="btn btn-danger btn-xs" onClick={recorder.stopRecording}>
        <Square size={11} />
        結束並存檔
      </button>
    </div>
  )
}
