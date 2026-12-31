/**
 * Store-only ZIP files. Recordings and PDFs are already compressed, and
 * referencing the original blobs keeps hours of audio out of memory.
 */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const MAX_BYTES = 0xffffffff
const READ_BYTES = 4 * 1024 * 1024
const UTF8_NAMES = 0x0800

async function crc32(blob: Blob): Promise<number> {
  let crc = 0xffffffff
  for (let at = 0; at < blob.size; at += READ_BYTES) {
    const bytes = new Uint8Array(await blob.slice(at, at + READ_BYTES).arrayBuffer())
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export interface ZipEntry {
  path: string
  blob: Blob
}

export async function createZip(entries: ZipEntry[], onProgress?: (done: number, total: number) => void): Promise<Blob> {
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const body: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0
  let directorySize = 0

  for (const [i, { path, blob }] of entries.entries()) {
    const name = new TextEncoder().encode(path)
    const crc = await crc32(blob)
    const header = (central: boolean) => {
      const view = new DataView(new ArrayBuffer(central ? 46 : 30))
      let at = 0
      const u16 = (v: number) => { view.setUint16(at, v, true); at += 2 }
      const u32 = (v: number) => { view.setUint32(at, v, true); at += 4 }
      u32(central ? 0x02014b50 : 0x04034b50)
      if (central) u16(20)
      u16(20)
      u16(UTF8_NAMES)
      u16(0)
      u16(time)
      u16(date)
      u32(crc)
      u32(blob.size)
      u32(blob.size)
      u16(name.length)
      u16(0)
      if (central) {
        u16(0)
        u16(0)
        u16(0)
        u32(0)
        u32(offset)
      }
      return view
    }
    directory.push(header(true), name)
    directorySize += 46 + name.length
    body.push(header(false), name, blob)
    offset += 30 + name.length + blob.size
    if (offset + directorySize > MAX_BYTES) {
      throw new Error('備份超過 4 GB，單一檔案放不下。請改用「只備份目前這場會議」分次備份。')
    }
    onProgress?.(i + 1, entries.length)
  }

  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, directorySize, true)
  end.setUint32(16, offset, true)
  return new Blob([...body, ...directory, end], { type: 'application/zip' })
}

/** Reads back files written by createZip, checking every byte against its checksum. */
export async function readZip(file: Blob, onProgress?: (done: number, total: number) => void): Promise<Map<string, Blob>> {
  const broken = () => new Error('備份檔不完整或已損壞，沒有還原任何資料。請重新複製檔案後再試。')
  const view = async (from: number, to: number) => new DataView(await file.slice(from, to).arrayBuffer())

  const tailStart = Math.max(0, file.size - 65_557)
  const tail = await view(tailStart, file.size)
  let at = tail.byteLength - 22
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at -= 1
  if (at < 0) throw broken()
  const count = tail.getUint16(at + 10, true)
  const size = tail.getUint32(at + 12, true)
  const start = tail.getUint32(at + 16, true)
  if (start + size > file.size) throw broken()

  const directory = await view(start, start + size)
  const files = new Map<string, Blob>()
  let pos = 0
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > directory.byteLength || directory.getUint32(pos, true) !== 0x02014b50) throw broken()
    if (directory.getUint16(pos + 10, true) !== 0) {
      throw new Error('這個檔案曾被重新壓縮，請選擇 App 原始下載的 .zip 備份檔。')
    }
    const crc = directory.getUint32(pos + 16, true)
    const length = directory.getUint32(pos + 20, true)
    const nameLength = directory.getUint16(pos + 28, true)
    const skip = directory.getUint16(pos + 30, true) + directory.getUint16(pos + 32, true)
    const local = directory.getUint32(pos + 42, true)
    if (pos + 46 + nameLength > directory.byteLength || local + 30 > file.size) throw broken()
    const path = new TextDecoder().decode(new Uint8Array(directory.buffer, pos + 46, nameLength))
    const localHeader = await view(local, local + 30)
    const dataAt = local + 30 + localHeader.getUint16(26, true) + localHeader.getUint16(28, true)
    const blob = file.slice(dataAt, dataAt + length)
    if (blob.size !== length || (await crc32(blob)) !== crc) throw broken()
    files.set(path, blob)
    pos += 46 + nameLength + skip
    onProgress?.(i + 1, count)
  }
  return files
}
