import { db, loadParticipantPresets, migrateGlossaryTerm, saveParticipantPresets } from '../db/database'
import type {
  AudioSegmentRecord,
  GlossaryTerm,
  Meeting,
  ParticipantPreset,
  ReferenceFileRecord,
} from '../types/meeting'
import { PasswordRequiredError, decryptBlob, encryptBlob, isEncryptedBackup } from '../utils/crypto'
import { formatFileSize, formatLocalDate, formatTimecode } from '../utils/format'
import { type ZipEntry, createZip, readZip } from '../utils/zip'
import { sanitizeFileName } from './exportService'

type Stored<T extends { blob: Blob }> = Omit<T, 'blob'> & { path: string }

interface BackupManifest {
  app: 'MeetBrief'
  version: 2
  exportedAt: string
  meetings: Meeting[]
  glossary: GlossaryTerm[]
  participantPresets: ParticipantPreset[]
  audioSegments: Stored<AudioSegmentRecord>[]
  referenceFiles: Stored<ReferenceFileRecord>[]
}

const MANIFEST = 'meetbrief-backup.json'

export type BackupProgress = (message: string) => void

export { PasswordRequiredError }

/** Everything stored on this device except AI keys, as a ZIP (or password-encrypted .mbbackup). */
export async function createFullBackup(
  meetingId: string | null,
  onProgress?: BackupProgress,
  password?: string
): Promise<{ blob: Blob; fileName: string; encrypted: boolean }> {
  onProgress?.('讀取本機資料...')
  const meetings = meetingId ? await db.meetings.where('id').equals(meetingId).toArray() : await db.meetings.toArray()
  if (!meetings.length) throw new Error('沒有可備份的會議')
  const ids = meetings.map((m) => m.id)
  const [audio, references, glossary] = await Promise.all([
    db.audioSegments.where('meetingId').anyOf(ids).toArray(),
    db.referenceFiles.where('meetingId').anyOf(ids).toArray(),
    db.glossary.toArray(),
  ])

  const folders = new Map(
    meetings.map((m, i) => [
      m.id,
      `${String(i + 1).padStart(2, '0')}_${m.dateStr}_${sanitizeFileName(m.title).slice(0, 40).trim()}`,
    ])
  )
  const entries: ZipEntry[] = []
  const used = new Set<string>()
  const place = <T extends { meetingId: string; fileName: string; blob: Blob }>(items: T[], kind: string) =>
    items.map(({ blob, ...meta }) => {
      const safe = sanitizeFileName(meta.fileName)
      let path = `${folders.get(meta.meetingId)}/${kind}/${safe}`
      for (let n = 2; used.has(path); n += 1) path = `${folders.get(meta.meetingId)}/${kind}/${n}_${safe}`
      used.add(path)
      entries.push({ path, blob })
      return { ...meta, path }
    })

  const manifest: BackupManifest = {
    app: 'MeetBrief',
    version: 2,
    exportedAt: new Date().toISOString(),
    meetings,
    glossary,
    participantPresets: loadParticipantPresets(),
    audioSegments: place(audio, '錄音') as Stored<AudioSegmentRecord>[],
    referenceFiles: place(references, '書面資料') as Stored<ReferenceFileRecord>[],
  }

  const list = [
    'MeetBrief 議錄助手 完整備份清單',
    `備份時間：${new Date().toLocaleString('zh-TW', { hour12: false })}`,
    '',
    '注意：此備份內含會議錄音、逐字稿與書面資料，請依機關或公司的資安規定保管與交付。',
    '不含 AI 金鑰。還原方式：「設定與詞庫」→「還原備份」，選擇這個備份原始檔。',
    '',
    ...meetings.flatMap((m) => [
      `■ ${m.title}（${m.dateStr}，${formatTimecode(m.durationSec)}）`,
      `  逐字稿 ${m.transcript.length} 段、委員意見 ${m.questions.length} 項、審查意見 ${(m.reviewerInquiries || []).length} 項`,
      ...[...manifest.audioSegments, ...manifest.referenceFiles]
        .filter((f) => f.meetingId === m.id)
        .map((f) => `  - ${f.path}（${formatFileSize(f.sizeBytes)}）`),
      '',
    ]),
  ].join('\r\n')

  const zipBlob = await createZip(
    [
      { path: MANIFEST, blob: new Blob([JSON.stringify(manifest)], { type: 'application/json' }) },
      { path: '備份清單.txt', blob: new Blob(['\ufeff', list], { type: 'text/plain' }) },
      ...entries,
    ],
    (done, total) => onProgress?.(`打包中 ${done}／${total}...`)
  )
  const scope = meetingId ? sanitizeFileName(meetings[0].title).slice(0, 40).trim() : '全部會議'
  const trimmedPwd = password?.trim()
  if (trimmedPwd) {
    onProgress?.('正在以 AES-256-GCM 加密備份檔...')
    const encryptedBlob = await encryptBlob(zipBlob, trimmedPwd)
    return {
      blob: encryptedBlob,
      fileName: `MeetBrief加密備份_${scope}_${formatLocalDate()}.mbbackup`,
      encrypted: true,
    }
  }
  return { blob: zipBlob, fileName: `MeetBrief完整備份_${scope}_${formatLocalDate()}.zip`, encrypted: false }
}

export interface RestoreResult {
  restored: number
  /** Meetings left alone because this device holds a newer version. */
  keptNewer: number
  files: number
}

function isMeeting(m: unknown): m is Meeting {
  const x = m as Meeting | null
  return Boolean(
    x && typeof x.id === 'string' && typeof x.title === 'string' &&
      Array.isArray(x.transcript) && Array.isArray(x.questions) && Array.isArray(x.referenceDocs) && x.summary
  )
}

/** Accepts full .zip backups, password-encrypted .mbbackup files, and older text-only .json files. Never overwrites newer work. */
export async function restoreBackup(
  file: Blob,
  onProgress?: BackupProgress,
  password?: string
): Promise<RestoreResult> {
  let targetFile = file
  if (await isEncryptedBackup(file)) {
    if (!password?.trim()) throw new PasswordRequiredError()
    onProgress?.('正在解密備份檔...')
    targetFile = await decryptBlob(file, password.trim())
  }

  const magic = new Uint8Array(await targetFile.slice(0, 2).arrayBuffer())
  let data: Partial<BackupManifest>
  let blobs = new Map<string, Blob>()
  if (magic[0] === 0x50 && magic[1] === 0x4b) {
    blobs = await readZip(targetFile, (done, total) => onProgress?.(`檢查檔案 ${done}／${total}...`))
    const manifest = blobs.get(MANIFEST)
    if (!manifest) throw new Error('這不是 MeetBrief 的備份檔')
    data = JSON.parse(await manifest.text()) as Partial<BackupManifest>
  } else {
    data = JSON.parse(await targetFile.text()) as Partial<BackupManifest>
  }
  if (!Array.isArray(data.meetings) || !data.meetings.every(isMeeting)) {
    throw new Error('備份檔格式不正確，找不到完整的會議資料')
  }

  const withBlob = <T extends { blob: Blob }>(items: Stored<T>[] | undefined): T[] =>
    (items || []).map(({ path, ...meta }) => {
      const blob = blobs.get(path)
      if (!blob) throw new Error(`備份檔缺少「${path}」，沒有還原任何資料`)
      const { mimeType } = meta as unknown as { mimeType: string }
      return { ...meta, blob: blob.slice(0, blob.size, mimeType) } as unknown as T
    })
  const audio = withBlob<AudioSegmentRecord>(data.audioSegments)
  const references = withBlob<ReferenceFileRecord>(data.referenceFiles)
  const { meetings } = data

  onProgress?.('寫入本機資料...')
  const result: RestoreResult = { restored: 0, keptNewer: 0, files: 0 }
  // One transaction: running out of space must not leave half a backup behind
  await db.transaction('rw', db.meetings, db.audioSegments, db.referenceFiles, db.glossary, async () => {
    for (const meeting of meetings) {
      const current = await db.meetings.get(meeting.id)
      if (current && current.updatedAt > meeting.updatedAt) {
        result.keptNewer += 1
        continue
      }
      await db.meetings.put(meeting)
      result.restored += 1
    }
    for (const segment of audio) {
      if (await db.audioSegments.get(segment.id)) continue
      await db.audioSegments.put(segment)
      result.files += 1
    }
    for (const reference of references) {
      if (await db.referenceFiles.get(reference.id)) continue
      await db.referenceFiles.put(reference)
      result.files += 1
    }
    if (Array.isArray(data.glossary)) await db.glossary.bulkPut(data.glossary.map(migrateGlossaryTerm))
  })
  if (Array.isArray(data.participantPresets)) {
    const known = loadParticipantPresets()
    const ids = new Set(known.map((p) => p.id))
    saveParticipantPresets([...known, ...data.participantPresets.filter((p) => p?.id && !ids.has(p.id))])
  }
  return result
}
