export const PCM_RATE = 16_000

/** Averages samples down to 16 kHz mono 16-bit; keeps its position between calls. */
export function createDownsampler(inputRate: number): (input: Float32Array) => Int16Array {
  const ratio = inputRate / PCM_RATE
  let sum = 0
  let count = 0
  let position = 0

  return (input) => {
    const out: number[] = []
    for (const sample of input) {
      sum += sample
      count += 1
      position += 1
      while (position >= ratio) {
        const value = Math.max(-1, Math.min(1, count ? sum / count : sample))
        out.push(Math.round(value * 32767))
        position -= ratio
        sum = 0
        count = 0
      }
    }
    return Int16Array.from(out)
  }
}

export function concatPcm(parts: Int16Array[]): Int16Array {
  const merged = new Int16Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    merged.set(part, at)
    at += part.length
  }
  return merged
}

export function encodeWav(parts: Int16Array[]): Blob {
  const bytes = parts.reduce((n, p) => n + p.byteLength, 0)
  const header = new DataView(new ArrayBuffer(44))
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) header.setUint8(at + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  header.setUint32(4, 36 + bytes, true)
  ascii(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, PCM_RATE, true)
  header.setUint32(28, PCM_RATE * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  ascii(36, 'data')
  header.setUint32(40, bytes, true)
  return new Blob([header, ...(parts as Int16Array<ArrayBuffer>[])], { type: 'audio/wav' })
}

export function computePcmRms(samples: Int16Array): number {
  if (!samples.length) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const norm = samples[i] / 32768
    sumSq += norm * norm
  }
  return Math.sqrt(sumSq / samples.length)
}

/** True when a PCM window has essentially no speech energy, avoiding wasted AI calls and silence hallucinations. */
export function isSilentPcm(samples: Int16Array, rmsThreshold = 0.004): boolean {
  return computePcmRms(samples) < rmsThreshold
}

export interface AudioWindow {
  /** Seconds since the start of this recording, pauses excluded. */
  startSec: number
  endSec: number
  samples: Int16Array
}

const WINDOW_SEC = 45
const CUT_SEARCH_SEC = 15
const QUIET_FRAME = Math.round(PCM_RATE * 0.3)

/** Cuts a continuous stream into windows (~30-45 s by default) at the quietest spot, so words are not split. */
export function createAudioWindower(onWindow: (window: AudioWindow) => void, windowSec = WINDOW_SEC) {
  let parts: Int16Array[] = []
  let length = 0

  const emit = (samples: Int16Array, startSec: number) =>
    onWindow({ startSec, endSec: startSec + samples.length / PCM_RATE, samples })

  return {
    push(samples: Int16Array, nowSec: number) {
      parts.push(samples)
      length += samples.length
      if (length < windowSec * PCM_RATE) return

      const all = concatPcm(parts)
      let quietest = Infinity
      let cut = all.length
      for (let at = all.length - CUT_SEARCH_SEC * PCM_RATE; at + QUIET_FRAME <= all.length; at += QUIET_FRAME) {
        let energy = 0
        for (let i = at; i < at + QUIET_FRAME; i += 1) energy += Math.abs(all[i])
        if (energy < quietest) {
          quietest = energy
          cut = at + QUIET_FRAME / 2
        }
      }
      // Derived from the recording clock, so dropped samples cannot accumulate as drift
      emit(all.slice(0, cut), Math.max(0, nowSec - all.length / PCM_RATE))
      const rest = all.slice(cut)
      parts = [rest]
      length = rest.length
    },
    flush(nowSec: number) {
      const all = concatPcm(parts)
      parts = []
      length = 0
      if (all.length >= PCM_RATE) emit(all, Math.max(0, nowSec - all.length / PCM_RATE))
    },
  }
}
