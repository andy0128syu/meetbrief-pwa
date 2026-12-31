/**
 * Web Crypto PBKDF2 + AES-GCM-256 encryption for sensitive meeting backups.
 * Format: [6 bytes magic "MBENC1"][16 bytes salt][12 bytes iv][ciphertext + 16 bytes GCM tag]
 */
const MAGIC = new Uint8Array([0x4d, 0x42, 0x45, 0x4e, 0x43, 0x31]) // "MBENC1"
const SALT_LEN = 16
const IV_LEN = 12
const PBKDF2_ITERATIONS = 200_000

export class PasswordRequiredError extends Error {
  constructor() {
    super('此備份檔已加密，請輸入還原密碼。')
    this.name = 'PasswordRequiredError'
  }
}

export async function isEncryptedBackup(blob: Blob): Promise<boolean> {
  if (blob.size < MAGIC.length + SALT_LEN + IV_LEN + 16) return false
  const head = new Uint8Array(await blob.slice(0, MAGIC.length).arrayBuffer())
  return MAGIC.every((b, i) => head[i] === b)
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

export async function encryptBlob(plain: Blob, password: string): Promise<Blob> {
  if (!crypto?.subtle) {
    throw new Error('目前環境不支援瀏覽器加密（需使用 HTTPS 或 localhost）')
  }
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN))
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN))
  const key = await deriveKey(password, salt)
  const plainBuf = await plain.arrayBuffer()
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plainBuf)
  return new Blob([MAGIC, salt, iv, cipher], { type: 'application/octet-stream' })
}

export async function decryptBlob(encrypted: Blob, password: string): Promise<Blob> {
  if (!crypto?.subtle) {
    throw new Error('目前環境不支援瀏覽器解密（需使用 HTTPS 或 localhost）')
  }
  if (!password) throw new PasswordRequiredError()
  const buf = await encrypted.arrayBuffer()
  if (buf.byteLength < MAGIC.length + SALT_LEN + IV_LEN + 16) {
    throw new Error('加密備份檔不完整或已損毀')
  }
  const salt = new Uint8Array(buf.slice(MAGIC.length, MAGIC.length + SALT_LEN))
  const iv = new Uint8Array(buf.slice(MAGIC.length + SALT_LEN, MAGIC.length + SALT_LEN + IV_LEN))
  const ciphertext = buf.slice(MAGIC.length + SALT_LEN + IV_LEN)
  const key = await deriveKey(password, salt)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
    return new Blob([plain], { type: 'application/zip' })
  } catch {
    throw new Error('解密失敗：密碼不正確或備份檔已損毀')
  }
}
