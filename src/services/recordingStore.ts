import { db } from '../db/database'
import type { AudioSegmentRecord } from '../types/meeting'
import { mixToMono } from '../utils/audioSplit'
import { generateId } from '../utils/format'
import { PCM_RATE, encodeWav } from '../utils/pcm'

export function audioExtension(mimeType: string): string {
  if (mimeType.includes('mp4')) return 'm4a'
  if (mimeType.includes('wav')) return 'wav'
  return mimeType.includes('ogg') ? 'ogg' : 'webm'
}

export function recordingFileName(recordingNo: number, mimeType: string): string {
  return `完整錄音_${String(recordingNo).padStart(2, '0')}.${audioExtension(mimeType)}`
}

const lockName = (recordingId: string) => `meetbrief-recording-${recordingId}`

/** Held while recording, so another open tab does not mistake it for a crashed one. */
export function holdRecordingLock(recordingId: string): () => void {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  navigator.locks?.request(lockName(recordingId), () => held).catch(() => {})
  return release
}

async function recoverOne(recordingId: string): Promise<void> {
  const chunks = await db.recordingChunks.where('recordingId').equals(recordingId).sortBy('seq')
  const first = chunks[0]
  const last = chunks[chunks.length - 1]
  if (!first) return
  await db.transaction('rw', db.meetings, db.audioSegments, db.recordingChunks, async () => {
    const meeting = await db.meetings.get(first.meetingId)
    if (meeting) {
      const blob = new Blob(chunks.map((c) => c.blob), { type: first.mimeType })
      const durationSec = Math.max(1, last.elapsedSec)
      await db.audioSegments.put({
        id: recordingId,
        meetingId: first.meetingId,
        fileName: `復原錄音_${recordingId.slice(-4)}.${audioExtension(first.mimeType)}`,
        mimeType: first.mimeType,
        sizeBytes: blob.size,
        durationSec,
        offsetSec: first.offsetSec,
        createdAt: first.createdAt,
        source: 'live-recording',
        blob,
      })
      await db.meetings.update(meeting.id, {
        durationSec: Math.max(meeting.durationSec, first.offsetSec + durationSec),
      })
    }
    await db.recordingChunks.where('recordingId').equals(recordingId).delete()
  })
}

/** Rebuilds recordings whose page was closed or crashed before they were finished. */
export async function recoverInterruptedRecordings(): Promise<number> {
  const ids = (await db.recordingChunks.orderBy('recordingId').uniqueKeys()) as string[]
  let recovered = 0
  for (const id of ids) {
    try {
      if (navigator.locks) {
        await navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
          if (!lock) return
          await recoverOne(id)
          recovered += 1
        })
      } else {
        await recoverOne(id)
        recovered += 1
      }
    } catch {
      // Chunks stay in place; the next launch tries again
    }
  }
  return recovered
}

/** Joins the one-minute files made by earlier versions into a single WAV recording. */
export async function mergeSegments(
  segments: AudioSegmentRecord[],
  onProgress: (done: number) => void
): Promise<AudioSegmentRecord> {
  const ordered = [...segments].sort((a, b) => a.createdAt - b.createdAt)
  const decoder = new OfflineAudioContext(1, 1, PCM_RATE)
  const parts: Int16Array[] = []
  for (const [i, seg] of ordered.entries()) {
    const audio = await decoder.decodeAudioData(await seg.blob.arrayBuffer()).catch(() => {
      throw new Error(`此瀏覽器無法讀取「${seg.fileName}」`)
    })
    const mono = mixToMono(audio)
    parts.push(Int16Array.from(mono, (v) => Math.max(-1, Math.min(1, v)) * 32767))
    onProgress(i + 1)
  }
  const blob = encodeWav(parts)
  return {
    id: generateId('seg'),
    meetingId: ordered[0].meetingId,
    fileName: '完整錄音_合併.wav',
    mimeType: 'audio/wav',
    sizeBytes: blob.size,
    durationSec: Math.round(parts.reduce((n, p) => n + p.length, 0) / PCM_RATE),
    offsetSec: ordered[0].offsetSec,
    createdAt: Date.now(),
    source: 'live-recording',
    blob,
  }
}
