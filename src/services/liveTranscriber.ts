import { type AudioWindow, PCM_RATE, concatPcm } from '../utils/pcm'

export interface LiveJob extends AudioWindow {
  meetingId: string
}

export interface LiveStatus {
  busy: boolean
  /** Position in the meeting up to which audio has been transcribed. */
  doneSec: number | null
  error: string
}

const MAX_REQUEST_SEC = 5 * 60
const MAX_QUEUED_SEC = 15 * 60
const RETRY_DELAYS_MS = [10_000, 20_000, 40_000, 60_000]
const MAX_ATTEMPTS_AFTER_STOP = 4

/**
 * Sends audio windows to the AI one request at a time, in order. While requests
 * fail (offline, rate limit) audio is queued and merged, then caught up later.
 */
export class LiveTranscriber {
  private queue: LiveJob[] = []
  private running = false
  private attempts = 0
  private stopped = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private status: LiveStatus = { busy: false, doneSec: null, error: '' }
  private readonly process: (job: LiveJob) => Promise<void>
  private readonly onStatus: (status: LiveStatus) => void

  constructor(process: (job: LiveJob) => Promise<void>, onStatus: (status: LiveStatus) => void) {
    this.process = process
    this.onStatus = onStatus
  }

  reset(): void {
    this.clear()
    this.stopped = false
    this.setStatus({ busy: false, doneSec: null, error: '' })
  }

  clear(): void {
    this.queue = []
    this.attempts = 0
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** Recording ended: finish what is queued, but do not retry forever. */
  finish(): void {
    this.stopped = true
  }

  enqueue(job: LiveJob): void {
    this.queue.push(job)
    let queued = this.queue.reduce((sum, j) => sum + (j.endSec - j.startSec), 0)
    while (queued > MAX_QUEUED_SEC && this.queue.length > 1) {
      const dropped = this.queue.shift()!
      queued -= dropped.endSec - dropped.startSec
    }
    if (!this.timer) void this.run()
  }

  private setStatus(patch: Partial<LiveStatus>): void {
    this.status = { ...this.status, ...patch }
    this.onStatus(this.status)
  }

  private takeNext(): LiveJob[] {
    const batch = [this.queue.shift()!]
    while (this.queue.length) {
      const next = this.queue[0]
      const last = batch[batch.length - 1]
      const contiguous = next.meetingId === last.meetingId && Math.abs(next.startSec - last.endSec) < 2
      if (!contiguous || next.endSec - batch[0].startSec > MAX_REQUEST_SEC) break
      batch.push(this.queue.shift()!)
    }
    return batch
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    this.setStatus({ busy: true })
    while (this.queue.length) {
      const batch = this.takeNext()
      const samples = concatPcm(batch.map((j) => j.samples))
      const { meetingId, startSec } = batch[0]
      try {
        const endSec = startSec + samples.length / PCM_RATE
        await this.process({ meetingId, startSec, endSec, samples })
        this.attempts = 0
        this.setStatus({ doneSec: endSec, error: '' })
      } catch (err) {
        this.attempts += 1
        const reason = err instanceof Error ? err.message : '未知錯誤'
        if (this.stopped && this.attempts >= MAX_ATTEMPTS_AFTER_STOP) {
          this.clear()
          this.setStatus({ error: `最後一段未能即時轉譯（${reason}），請用「AI 完整轉譯」補齊。` })
          break
        }
        this.queue.unshift(...batch)
        const delay = RETRY_DELAYS_MS[Math.min(this.attempts, RETRY_DELAYS_MS.length) - 1]
        this.setStatus({ error: `AI 暫時無法回應，錄音不受影響，${delay / 1000} 秒後自動重試（${reason}）` })
        this.timer = setTimeout(() => {
          this.timer = null
          void this.run()
        }, delay)
        break
      }
    }
    this.running = false
    this.setStatus({ busy: false })
  }
}
