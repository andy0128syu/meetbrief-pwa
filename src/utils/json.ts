export class TruncatedResponseError extends Error {}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim()
  const fence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)(?:```\s*)?$/i)
  const body = (fence ? fence[1] : trimmed).trim()
  const firstBrace = body.indexOf('{')
  return firstBrace > 0 ? body.slice(firstBrace) : body
}

/**
 * Closes a JSON document that was cut off mid-way, keeping every object/array
 * that had already been completed. Returns null when nothing is recoverable.
 */
function repairTruncatedJson(text: string): string | null {
  const stack: string[] = []
  let inString = false
  let escaped = false
  let cutAt = -1
  let closers = ''

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') stack.push('}')
    else if (ch === '[') stack.push(']')
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null
      cutAt = i + 1
      closers = [...stack].reverse().join('')
      if (!stack.length) break
    }
  }
  return cutAt > 0 ? text.slice(0, cutAt) + closers : null
}

export interface ParsedModelJson<T> {
  value: T
  truncated: boolean
}

export function parseModelJson<T>(raw: string): ParsedModelJson<T> {
  const text = extractJsonText(raw)
  try {
    return { value: JSON.parse(text) as T, truncated: false }
  } catch {
    const repaired = repairTruncatedJson(text)
    if (repaired) {
      try {
        // Trailing prose after a complete document is not a truncation
        const complete = text.startsWith(repaired)
        return { value: JSON.parse(repaired) as T, truncated: !complete }
      } catch {
        // fall through to the readable error below
      }
    }
    throw new TruncatedResponseError('AI 回覆的內容不完整，無法解析。請再試一次；若仍失敗，請改用較短的音檔或其他模型。')
  }
}
