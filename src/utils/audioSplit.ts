import { PCM_RATE, createAudioWindower, encodeWav } from './pcm'

export interface AudioPiece {
  startSec: number
  endSec: number
  blob: Blob
}

/** Cuts a recording at pauses into WAV pieces; null when this browser cannot decode the file. */
export async function splitAudio(file: Blob, pieceSec?: number): Promise<AudioPiece[] | null> {
  if (typeof OfflineAudioContext === 'undefined') return null
  try {
    const audio = await new OfflineAudioContext(1, 1, PCM_RATE).decodeAudioData(await file.arrayBuffer())
    const channel = audio.getChannelData(0)
    const pieces: AudioPiece[] = []
    const windower = createAudioWindower(
      (w) => pieces.push({ startSec: w.startSec, endSec: w.endSec, blob: encodeWav([w.samples]) }),
      pieceSec
    )
    for (let at = 0; at < channel.length; at += PCM_RATE) {
      const second = channel.subarray(at, at + PCM_RATE)
      const samples = Int16Array.from(second, (v) => Math.max(-1, Math.min(1, v)) * 32767)
      windower.push(samples, (at + second.length) / PCM_RATE)
    }
    windower.flush(channel.length / PCM_RATE)
    return pieces.length ? pieces : null
  } catch {
    return null
  }
}

/** Short pieces of a recording as WAV; null when it cannot be decoded here. */
export async function extractClips(
  file: Blob,
  ranges: Array<{ startSec: number; lengthSec: number }>
): Promise<Array<Blob | null> | null> {
  if (typeof OfflineAudioContext === 'undefined') return null
  try {
    const audio = await new OfflineAudioContext(1, 1, PCM_RATE).decodeAudioData(await file.arrayBuffer())
    const channel = audio.getChannelData(0)
    return ranges.map(({ startSec, lengthSec }) => {
      const from = Math.max(0, Math.round(startSec * PCM_RATE))
      const samples = channel.subarray(from, from + Math.round(lengthSec * PCM_RATE))
      if (samples.length < PCM_RATE) return null
      return encodeWav([Int16Array.from(samples, (v) => Math.max(-1, Math.min(1, v)) * 32767)])
    })
  } catch {
    return null
  }
}
