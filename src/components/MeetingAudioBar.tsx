import { Download } from 'lucide-react'
import type { MeetingAudio } from '../hooks/useMeetingAudio'
import { downloadRecording } from '../services/exportService'
import type { Meeting } from '../types/meeting'
import { formatTimecode } from '../utils/format'

export function MeetingAudioBar({ audio, meeting }: { audio: MeetingAudio; meeting: Meeting }) {
  const { segment, segments, url } = audio
  if (!url || !segment) return null
  return (
    <div className="meeting-audio-bar">
      {segments.length > 1 ? (
        <select
          aria-label="選擇錄音檔"
          className="select-inline"
          style={{ maxWidth: 260 }}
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
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-secondary)' }}>音訊回放：{segment.fileName}</span>
      )}
      <audio
        ref={audio.audioRef}
        controls
        src={url}
        onLoadedMetadata={audio.onLoaded}
        style={{ height: 32, flex: 1, minWidth: 220 }}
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
