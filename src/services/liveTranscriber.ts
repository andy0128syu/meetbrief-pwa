import { formatTimecode } from '../utils/format'
import { type AudioWindow, PCM_RATE, concatPcm } from '../utils/pcm'
import { AIServiceError } from './geminiClient'

export interface LiveJob extends AudioWindow {
  meetingId: string
}

export interface LiveStatus {
  busy: boolean
  /** Position in the meeting up to which audio has been transcribed. */
  doneSec: number | null
  /** Seconds of audio still waiting for the AI. */
  queuedSec: number
  error: string
}

// Small requests answer sooner and lose less when one fails
const MAX_REQUEST_SEC = 95
const MAX_QUEUED_SEC = 30 * 60
const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 20_000, 30_000]
const MAX_ATTEMPTS_AFTER_STOP = 8
const MAX_BAD_REPLIES = 2
const IDLE: LiveStatus = { busy: false, doneSec: null, queuedSec: 0, error: '' }

const secondsOf = (jobs: LiveJob[]) => Math.round(jobs.reduce((sum, j) => sum + (j.endSec - j.startSec), 0))

/**
 * Sends audio windows to the AI one request at a time, in order. While the
 * service is unavailable audio is queued and caught up later. A window whose
 * reply is unusable is set aside, so it cannot hold up everything after it.
 */
export class LiveTranscriber {
  private queue: LiveJob[] = []
  private setAside: LiveJob[] = []
  private missed: LiveJob[] = []
  private running = false
  private generation = 0
  private attempts = 0
  private badReplies = 0
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private status: LiveStatus = IDLE
  private readonly process: (job: LiveJob) => Promise<void>
  private readonly onStatus: (status: LiveStatus) => void

  constructor(process: (job: LiveJob) => Promise<void>, onStatus: (status: LiveStatus) => void) {
    this.process = process
    this.onStatus = onStatus
  }

  reset(): void {
    this.clear()
    this.stopped = false
    this.setStatus(IDLE)
  }

  clear(): void {
    this.generation += 1
    this.queue = []
    this.setAside = []
    this.missed = []
    this.attempts = 0
    this.badReplies = 0
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.setStatus({ queuedSec: 0, error: '' })
  }

  /** Recording ended: finish what is queued, give set-aside windows one more chance, then stop. */
  finish(): void {
    this.stopped = true
    this.queue.push(...this.setAside)
    this.setAside = []
    if (!this.timer) void this.run()
  }

  enqueue(job: LiveJob): void {
    this.queue.push(job)
    while (secondsOf(this.queue) > MAX_QUEUED_SEC && this.queue.length > 1) {
      this.missed.push(this.queue.shift()!)
    }
    this.setStatus({ queuedSec: secondsOf(this.queue) })
    if (!this.timer) void this.run()
  }

  private setStatus(patch: Partial<LiveStatus>): void {
    this.status = { ...this.status, ...patch }
    this.onStatus(this.status)
  }

  private takeNext(): LiveJob[] {
    const batch = [this.queue.shift()!]
    // After an unusable reply, retry the window on its own
    while (this.queue.length && !this.badReplies) {
      const next = this.queue[0]
      const last = batch[batch.length - 1]
      const contiguous = next.meetingId === last.meetingId && Math.abs(next.startSec - last.endSec) < 2
      if (!contiguous || next.endSec - batch[0].startSec > MAX_REQUEST_SEC) break
      batch.push(this.queue.shift()!)
    }
    return batch
  }

  private reportMissed(): void {
    if (!this.missed.length) return
    const times = this.missed
      .sort((a, b) => a.startSec - b.startSec)
      .map((j) => `${formatTimecode(j.startSec)}–${formatTimecode(j.endSec)}`)
    this.setStatus({
      error: `有 ${times.length} 段未能即時轉譯（${times.slice(0, 5).join('、')}${times.length > 5 ? '…' : ''}），錄音完整保留，可用「AI 完整轉譯」補齊。`,
    })
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    this.setStatus({ busy: true })
    while (this.queue.length) {
      const generation = this.generation
      const batch = this.takeNext()
      const samples = concatPcm(batch.map((j) => j.samples))
      const { meetingId, startSec } = batch[0]
      const endSec = startSec + samples.length / PCM_RATE
      try {
        await this.process({ meetingId, startSec, endSec, samples })
        if (generation !== this.generation) continue
        this.attempts = 0
        this.badReplies = 0
        this.setStatus({
          doneSec: Math.max(this.status.doneSec ?? 0, endSec),
          queuedSec: secondsOf(this.queue),
          error: '',
        })
      } catch (err) {
        if (generation !== this.generation) continue
        if (!(err instanceof AIServiceError)) {
          this.badReplies += 1
          if (this.badReplies < MAX_BAD_REPLIES) this.queue.unshift(...batch)
          else {
            this.badReplies = 0
            // Only the first window was retried alone; the rest is already back in the queue
            if (this.stopped) this.missed.push(...batch)
            else this.setAside.push(...batch)
          }
          this.setStatus({ queuedSec: secondsOf(this.queue) })
          continue
        }
        this.attempts += 1
        this.queue.unshift(...batch)
        if (this.stopped && this.attempts >= MAX_ATTEMPTS_AFTER_STOP) {
          this.missed.push(...this.queue)
          this.queue = []
          break
        }
        const delay = RETRY_DELAYS_MS[Math.min(this.attempts, RETRY_DELAYS_MS.length) - 1]
        this.setStatus({
          queuedSec: secondsOf(this.queue),
          error: `錄音不受影響，${delay / 1000} 秒後自動補上（${err.message}）`,
        })
        this.timer = setTimeout(() => {
          this.timer = null
          void this.run()
        }, delay)
        break
      }
    }
    this.running = false
    this.setStatus({ busy: false, queuedSec: secondsOf(this.queue) })
    if (this.stopped && !this.queue.length) this.reportMissed()
  }
}
