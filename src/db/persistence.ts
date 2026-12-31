import type { Meeting } from '../types/meeting'

/**
 * Debounced, serialized per-meeting IndexedDB writer.
 * Prevents full-object writes on every keystroke and guarantees newer updates
 * are never overwritten by slower earlier writes.
 */
export class MeetingPersistenceQueue {
  private pending = new Map<string, Meeting>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private chains = new Map<string, Promise<void>>()
  private failedIds = new Set<string>()
  private readonly writeFn: (meeting: Meeting) => Promise<unknown>
  private readonly onFailureChange: (hasFailures: boolean) => void
  private readonly delayMs: number

  constructor(
    writeFn: (meeting: Meeting) => Promise<unknown>,
    onFailureChange: (hasFailures: boolean) => void,
    delayMs = 350
  ) {
    this.writeFn = writeFn
    this.onFailureChange = onFailureChange
    this.delayMs = delayMs
  }

  schedule(meeting: Meeting, immediate = false): void {
    const id = meeting.id
    this.pending.set(id, meeting)
    const existing = this.timers.get(id)
    if (existing) clearTimeout(existing)

    if (immediate || this.delayMs <= 0) {
      this.timers.delete(id)
      void this.flushOne(id)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(id)
      void this.flushOne(id)
    }, this.delayMs)
    this.timers.set(id, timer)
  }

  cancel(id: string): void {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.pending.delete(id)
    if (this.failedIds.delete(id)) {
      this.onFailureChange(this.failedIds.size > 0)
    }
  }

  private flushOne(id: string): Promise<void> {
    const prev = this.chains.get(id) ?? Promise.resolve()
    const next = prev.then(async () => {
      const latest = this.pending.get(id)
      if (!latest) return
      this.pending.delete(id)
      try {
        await this.writeFn(latest)
        if (this.failedIds.delete(id)) {
          this.onFailureChange(this.failedIds.size > 0)
        }
      } catch {
        this.failedIds.add(id)
        this.onFailureChange(true)
      }
      // If another update arrived while this write was in flight, write it immediately
      if (this.pending.has(id) && !this.timers.has(id)) {
        await this.flushOne(id)
      }
    })
    this.chains.set(id, next)
    return next
  }

  async flushAll(): Promise<void> {
    const ids = new Set([...this.timers.keys(), ...this.pending.keys()])
    for (const id of ids) {
      const timer = this.timers.get(id)
      if (timer) clearTimeout(timer)
      this.timers.delete(id)
      void this.flushOne(id)
    }
    await Promise.allSettled([...this.chains.values()])
  }

  clearFailures(): void {
    this.failedIds.clear()
    this.onFailureChange(false)
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
