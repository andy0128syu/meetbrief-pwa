export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite'
// Cheapest first; each model has its own capacity and quota
const FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
]
const BUSY_COOLDOWN_MS = 60_000
const ROUND_DELAYS_MS = [3_000, 8_000, 20_000, 40_000]

/** The AI service refused or did not answer; the audio or prompt itself may be fine. */
export class AIServiceError extends Error {}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  )
}

export function createUserAbortError(): DOMException {
  return new DOMException('已取消操作', 'AbortError')
}

export function combineSignals(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (!external) return timeout
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, external])
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(external.aborted ? external.reason : timeout.reason)
  if (external.aborted || timeout.aborted) {
    onAbort()
    return ctrl.signal
  }
  external.addEventListener('abort', onAbort, { once: true })
  timeout.addEventListener('abort', onAbort, { once: true })
  return ctrl.signal
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createUserAbortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(createUserAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface GeminiRequestOptions {
  /** How often to go through all models before giving up. */
  rounds?: number
  timeoutMs?: number
  onWait?: (seconds: number) => void
  signal?: AbortSignal
}

const unavailableUntil = new Map<string, number>()

export function resetGeminiAvailability(): void {
  unavailableUntil.clear()
}

function describeFailure(status: number, body: string): string {
  if (status === 503 || status === 500 || status === 502 || status === 504) return `Google 的 AI 伺服器忙碌中 (${status})`
  if (status === 429) {
    return /PerDay/i.test(body)
      ? '這把 Gemini 金鑰今天的額度已用完 (429)'
      : 'Gemini 用量達到每分鐘上限 (429)'
  }
  const hint = status === 401 ? '（若是剛建立的 AQ. 新金鑰，Google 約需 1 分鐘啟用，請稍候再重試）' : ''
  return `(${status})${hint} ${body.slice(0, 260)}`
}

/**
 * Overloaded, rate-limited or retired models are skipped in favour of the next
 * one; when none answers, the whole list is tried again after a growing pause.
 */
export async function postGeminiGenerateContent(
  apiKey: string,
  preferredModel: string,
  payload: Record<string, unknown>,
  label: string,
  { rounds = 3, timeoutMs = 240_000, onWait, signal }: GeminiRequestOptions = {}
): Promise<Response> {
  const models = Array.from(new Set([preferredModel || DEFAULT_GEMINI_MODEL, ...FALLBACK_MODELS]))
  const body = JSON.stringify(payload)
  let reason = ''

  for (let round = 0; round < rounds; round += 1) {
    if (signal?.aborted) throw createUserAbortError()
    if (round > 0) {
      const delay = ROUND_DELAYS_MS[Math.min(round, ROUND_DELAYS_MS.length) - 1] * (1 + Math.random() * 0.3)
      onWait?.(Math.round(delay / 1000))
      await sleepAbortable(delay, signal)
    }
    const now = Date.now()
    const busy = (model: string) => (unavailableUntil.get(model) ?? 0) > now
    const order = [...models.filter((m) => !busy(m)), ...models.filter(busy)].filter(
      (m) => unavailableUntil.get(m) !== Infinity
    )

    for (const model of order) {
      if (signal?.aborted) throw createUserAbortError()
      let status: number
      let text: string
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body,
            signal: combineSignals(timeoutMs, signal),
          }
        )
        status = res.status
        // Read here, so a connection lost halfway through the reply is retried as well
        text = await res.text()
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) throw createUserAbortError()
        if (err instanceof DOMException && err.name === 'TimeoutError') {
          unavailableUntil.set(model, Date.now() + BUSY_COOLDOWN_MS)
          reason = `AI 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應`
        } else {
          reason = '網路連線中斷'
        }
        // Another model would not help with a slow or missing connection right now
        break
      }

      if (status >= 200 && status < 300) {
        unavailableUntil.delete(model)
        return new Response(text)
      }
      reason = describeFailure(status, text)
      if (status === 404) unavailableUntil.set(model, Infinity)
      else if (status === 429 || status === 408 || status >= 500) {
        unavailableUntil.set(model, Date.now() + BUSY_COOLDOWN_MS)
      } else throw new AIServiceError(`${label}：${reason}`)
    }
  }
  throw new AIServiceError(`${label}：${reason || '找不到可用的 Gemini 模型'}`)
}
