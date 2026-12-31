import { Download, RotateCcw, RotateCw } from 'lucide-react'
import { type MeetingAudio, PLAYBACK_RATES } from '../hooks/useMeetingAudio'
import { downloadRecording } from '../services/exportService'
import type { Meeting } from '../types/meeting'
import { formatTimecode } from '../utils/format'

export function MeetingAudioBar({ audio, meeting }: { audio: MeetingAudio; meeting: Meeting }) {
  const { segment, segments, url, playbackRate } = audio
  if (!url || !segment) return null

  const cycleRate = () => {
    const idx = PLAYBACK_RATES.indexOf(playbackRate as (typeof PLAYBACK_RATES)[number])
    const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]
    audio.setPlaybackRate(next)
  }

  return (
    <div className="meeting-audio-bar">
      {segments.length > 1 ? (
        <select
          aria-label="選擇錄音檔"
          className="select-inline"
          style={{ maxWidth: 240 }}
          value={segment.id}
          onChange={(e) => audio.select(e.target.value)}
        >
          {segments.map((s) => (
            <option key={s.id} value={s.id}>
              {formatTimecode(s.offsetSec)} 起｜{s.fileName}
            </option>
          ))}
        </select>
      ) : (
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-secondary)' }}>
          音訊回放：{segment.fileName}
        </span>
      )}
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={() => audio.seekBy(-5)}
          title="倒轉 5 秒"
          aria-label="倒轉 5 秒"
        >
          <RotateCcw size={13} />
          -5s
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={() => audio.seekBy(5)}
          title="快轉 5 秒"
          aria-label="快轉 5 秒"
        >
          +5s
          <RotateCw size={13} />
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          style={{ minWidth: 46, fontFamily: 'var(--font-mono)' }}
          onClick={cycleRate}
          title="點擊切換播放倍速（1x / 1.25x / 1.5x / 2x）"
          aria-label={`播放速度 ${playbackRate} 倍`}
        >
          {playbackRate}x
        </button>
      </div>
      <audio
        ref={audio.audioRef}
        controls
        src={url}
        onLoadedMetadata={audio.onLoaded}
        onTimeUpdate={audio.onTimeUpdate}
        onPlay={() => audio.onPlayStateChange(true)}
        onPause={() => audio.onPlayStateChange(false)}
        onEnded={() => audio.onPlayStateChange(false)}
        style={{ height: 32, flex: 1, minWidth: 200 }}
      />
      {segment.source !== 'live-chunk' && (
        <button
          id="btn-download-recording"
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => downloadRecording(meeting, segment)}
        >
          <Download size={14} />
          下載錄音
        </button>
      )}
    </div>
  )
}
