import type { GlossaryTerm } from '../types/meeting'

export function generateId(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function formatTimecode(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds || 0))
  const hrs = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / Math.pow(1024, i)
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`
}

/** Calendar date in the user's own time zone (toISOString would give the UTC date). */
export function formatLocalDate(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

interface GlossaryMatcher {
  pattern: RegExp | null
  replacements: Map<string, string>
}

const matcherCache = new WeakMap<GlossaryTerm[], GlossaryMatcher>()

function getGlossaryMatcher(glossary: GlossaryTerm[]): GlossaryMatcher {
  const cached = matcherCache.get(glossary)
  if (cached) return cached

  const replacements = new Map<string, string>()
  for (const item of glossary) {
    for (const alias of item.aliases || []) {
      const trimmed = alias.trim()
      if (trimmed && !replacements.has(trimmed)) replacements.set(trimmed, item.term)
    }
  }
  // Correct terms match themselves, so an alias inside a correct term is never rewritten
  for (const item of glossary) {
    if (item.term) replacements.set(item.term, item.term)
  }
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length)
  const pattern = keys.length
    ? new RegExp(keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
    : null
  const matcher = { pattern, replacements }
  matcherCache.set(glossary, matcher)
  return matcher
}

export function applyGlossaryCorrections(text: string, glossary: GlossaryTerm[]): string {
  const { pattern, replacements } = getGlossaryMatcher(glossary)
  if (!pattern) return text
  return text.replace(pattern, (hit) => replacements.get(hit) ?? hit)
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mov: 'video/quicktime',
  '3gp': 'audio/3gpp',
  amr: 'audio/amr',
  wma: 'audio/x-ms-wma',
}

export const SUPPORTED_AUDIO_ACCEPT =
  'audio/*,.m4a,.mp3,.wav,.ogg,.webm,.aac,.flac,.opus,.mp4,.mov,.3gp,.amr,.wma'

export function resolveAudioMimeType(file: File | Blob, fileName = ''): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
  if (ext && EXTENSION_MIME_MAP[ext]) {
    return EXTENSION_MIME_MAP[ext]
  }
  if (file.type && file.type !== 'application/octet-stream') {
    if (file.type === 'audio/x-m4a' || file.type === 'audio/m4a') return 'audio/mp4'
    return file.type
  }
  return 'audio/mp4'
}

export function probeAudioDuration(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob)
    const audio = new Audio()
    audio.preload = 'metadata'
    const cleanup = () => {
      URL.revokeObjectURL(url)
    }
    audio.onloadedmetadata = () => {
      const duration = Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0
      cleanup()
      resolve(duration)
    }
    audio.onerror = () => {
      cleanup()
      resolve(0)
    }
    audio.src = url
  })
}

export function getBestRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  // MP4 first: a downloaded .m4a opens on iPhone, iPad, Windows and Android alike
  const candidates = [
    'audio/mp4;codecs=mp4a.40.2',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ]
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type
    }
  }
  return ''
}
