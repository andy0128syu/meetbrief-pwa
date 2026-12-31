import {
  BookMarked,
  CheckCircle2,
  Database,
  Download,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  Mic,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_GLOSSARY,
  type StorageUsageSummary,
  clearMeetingMedia,
  db,
  getStorageUsageSummary,
  saveAISettings,
} from '../db/database'
import type { AIProvider, AISettings, ApiKeyStorageMode, GlossaryTerm, Meeting, ThemeMode } from '../types/meeting'
import { clearCachedGeminiFiles, fetchAvailableGeminiModels, testAIConnection } from '../services/aiService'
import { PasswordRequiredError, type RestoreResult, createFullBackup } from '../services/backupService'
import { downloadBlob, exportFullBackupJson } from '../services/exportService'
import { formatFileSize, generateId } from '../utils/format'

interface SettingsGlossaryViewProps {
  settings: AISettings
  glossary: GlossaryTerm[]
  meetings: Meeting[]
  onSettingsChange: (next: AISettings) => void
  onGlossaryChange: (next: GlossaryTerm[]) => void
  activeMeeting: Meeting
  isRecording: boolean
  onRestoreBackup: (
    file: File,
    onProgress: (message: string) => void,
    password?: string
  ) => Promise<RestoreResult>
  onMediaCleared: (meetingId: string) => void
  onClearAllLocalData: () => Promise<void>
  onResetDemos: () => Promise<void>
  onNotify: (msg: string) => void
}

const DEFAULT_MODEL_OPTIONS = [
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite（推薦：免費額度高、長音檔高速轉譯）' },
  { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash（高精準度多模態語音與審查分析）' },
  { id: 'gemini-3.6-flash', label: 'gemini-3.6-flash（穩定版多模態轉譯）' },
]

export function SettingsGlossaryView({
  settings,
  glossary,
  meetings,
  onSettingsChange,
  onGlossaryChange,
  activeMeeting,
  isRecording,
  onRestoreBackup,
  onMediaCleared,
  onClearAllLocalData,
  onResetDemos,
  onNotify,
}: SettingsGlossaryViewProps) {
  const [testing, setTesting] = useState(false)
  const [loadingModels, setLoadingModels] = useState(false)
  const [detectedModels, setDetectedModels] = useState<string[]>([])
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null)
  const [newTerm, setNewTerm] = useState('')
  const [newAliases, setNewAliases] = useState('')
  const [newCategory, setNewCategory] = useState('工程術語')
  const [newNote, setNewNote] = useState('')
  const [backupStage, setBackupStage] = useState<string | null>(null)
  const [backupResult, setBackupResult] = useState<{ ok: boolean; msg: string } | null>(null)
  const [backupPassword, setBackupPassword] = useState('')
  const [pendingEncryptedFile, setPendingEncryptedFile] = useState<File | null>(null)
  const [restorePassword, setRestorePassword] = useState('')
  const [confirmClearAll, setConfirmClearAll] = useState(false)
  const [storageInfo, setStorageInfo] = useState<StorageUsageSummary | null>(null)
  const [mics, setMics] = useState<Array<{ deviceId: string; label: string }>>([])
  const backupInputRef = useRef<HTMLInputElement | null>(null)

  const refreshStorage = useCallback(async () => {
    const summary = await getStorageUsageSummary()
    setStorageInfo(summary)
  }, [])

  const refreshMics = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      setMics(
        devices
          .filter((d) => d.kind === 'audioinput')
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label || `麥克風 ${idx + 1}（授與麥克風權限後將顯示裝置名稱）`,
          }))
      )
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    let active = true
    void getStorageUsageSummary().then((summary) => {
      if (active) setStorageInfo(summary)
    })
    if (navigator.mediaDevices?.enumerateDevices) {
      void navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          if (!active) return
          setMics(
            devices
              .filter((d) => d.kind === 'audioinput')
              .map((d, idx) => ({
                deviceId: d.deviceId,
                label: d.label || `麥克風 ${idx + 1}（授與麥克風權限後將顯示裝置名稱）`,
              }))
          )
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [])

  const updateSettings = (patch: Partial<AISettings>) => {
    const next = { ...settings, ...patch }
    saveAISettings(next)
    onSettingsChange(next)
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const msg = await testAIConnection(settings)
      setTestResult({ ok: true, msg })
      onNotify(msg)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '連線失敗'
      setTestResult({ ok: false, msg })
    } finally {
      setTesting(false)
    }
  }

  const handleDetectModels = async () => {
    setLoadingModels(true)
    try {
      const list = await fetchAvailableGeminiModels(settings.geminiApiKey)
      setDetectedModels(list)
      if (list.length > 0 && !list.includes(settings.geminiModel)) {
        const preferred =
          list.find((m) => m.includes('3.5-flash-lite')) ||
          list.find((m) => m.includes('flash')) ||
          list[0]
        updateSettings({ geminiModel: preferred })
      }
      onNotify(`已偵測到 ${list.length} 個此金鑰可用的 Gemini 模型！`)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '偵測模型清單失敗')
    } finally {
      setLoadingModels(false)
    }
  }

  const modelOptions = (() => {
    const seen = new Set(DEFAULT_MODEL_OPTIONS.map((m) => m.id))
    const merged = [...DEFAULT_MODEL_OPTIONS]
    for (const id of detectedModels) {
      if (!seen.has(id)) {
        seen.add(id)
        merged.push({ id, label: `${id}（帳號可用）` })
      }
    }
    if (settings.geminiModel && !seen.has(settings.geminiModel)) {
      merged.unshift({ id: settings.geminiModel, label: settings.geminiModel })
    }
    return merged
  })()

  const handleAddTerm = async () => {
    const term = newTerm.trim()
    if (!term) return
    const aliases = newAliases
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const entry: GlossaryTerm = {
      id: generateId('g'),
      term,
      aliases,
      category: newCategory.trim() || '專業術語',
      note: newNote.trim() || undefined,
    }
    await db.glossary.put(entry)
    onGlossaryChange([entry, ...glossary])
    setNewTerm('')
    setNewAliases('')
    setNewNote('')
    onNotify(`已加入專業術語「${term}」`)
  }

  const handleDeleteTerm = async (id: string) => {
    await db.glossary.delete(id)
    onGlossaryChange(glossary.filter((g) => g.id !== id))
  }

  const handleRestoreGlossary = async () => {
    await db.glossary.clear()
    await db.glossary.bulkPut(DEFAULT_GLOSSARY)
    onGlossaryChange([...DEFAULT_GLOSSARY])
    onNotify('已還原預設工程／公部門審查術語詞庫')
  }

  const handleFullBackup = async (meetingId: string | null) => {
    setBackupResult(null)
    setBackupStage('準備備份...')
    try {
      const { blob, fileName, encrypted } = await createFullBackup(
        meetingId,
        setBackupStage,
        backupPassword.trim() || undefined
      )
      downloadBlob(blob, fileName, 10 * 60_000)
      setBackupResult({
        ok: true,
        msg: `已產生${encrypted ? ' AES-256 加密備份' : ''}「${fileName}」（${formatFileSize(blob.size)}）。請確認檔案已出現在下載資料夾，再清除 App 內的任何資料。`,
      })
    } catch (err) {
      setBackupResult({ ok: false, msg: `備份失敗：${err instanceof Error ? err.message : '未知錯誤'}` })
    } finally {
      setBackupStage(null)
    }
  }

  const handleBackupFileChange = async (file: File, pwd?: string) => {
    setBackupResult(null)
    setBackupStage('讀取備份檔...')
    try {
      const { restored, keptNewer, files } = await onRestoreBackup(file, setBackupStage, pwd)
      setPendingEncryptedFile(null)
      setRestorePassword('')
      setBackupResult({
        ok: true,
        msg: `已還原 ${restored} 場會議、${files} 個錄音或書面檔案。${
          keptNewer ? `另有 ${keptNewer} 場因本機內容較新而保留原樣；若要改用備份版本，請先刪除該會議再還原。` : ''
        }`,
      })
      void refreshStorage()
    } catch (err) {
      if (err instanceof PasswordRequiredError) {
        setPendingEncryptedFile(file)
        setBackupResult({ ok: false, msg: '此備份檔已加密，請在下方輸入密碼後點擊「解密並還原」。' })
      } else {
        setBackupResult({
          ok: false,
          msg: `還原失敗，本機資料未變更：${err instanceof SyntaxError ? '檔案格式不正確' : err instanceof Error ? err.message : '未知錯誤'}`,
        })
      }
    } finally {
      setBackupStage(null)
    }
  }

  const handleClearMeetingMedia = async (meetingId: string, title: string) => {
    if (isRecording) {
      onNotify('錄音進行中，請先結束錄音再清理媒體檔')
      return
    }
    const { deletedAudio, deletedPdfs } = await clearMeetingMedia(meetingId)
    onMediaCleared(meetingId)
    await refreshStorage()
    onNotify(`已釋放「${title}」的 ${deletedAudio} 個音檔與 ${deletedPdfs} 份 PDF（逐字稿與意見表完整保留）`)
  }

  const storagePercent =
    storageInfo && storageInfo.quotaBytes > 0
      ? Math.min(100, Math.round((storageInfo.usageBytes / storageInfo.quotaBytes) * 100))
      : 0

  return (
    <div className="scroll-page">
      <div className="page-container">
        {/* AI Engine Config */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h1 className="card-title">
                <KeyRound size={18} />
                雲端 AI 引擎設定
              </h1>
              <p className="card-subtitle">
                金鑰僅儲存在你的瀏覽器本機；在共用電腦上建議切換為「僅限本次分頁」，關閉視窗即自動清除。使用 AI 功能時，音檔、逐字稿與書面資料會直接傳送給你選擇的 AI 服務。
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {settings.provider === 'gemini' && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleDetectModels}
                    disabled={loadingModels || !settings.geminiApiKey.trim()}
                  >
                    {loadingModels ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                    偵測可用模型
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      clearCachedGeminiFiles(settings.geminiApiKey)
                      onNotify('已清除本次工作階段的 Gemini 雲端 PDF 暫存')
                    }}
                    disabled={!settings.geminiApiKey.trim()}
                    title="立刻刪除上傳至 Gemini Files API 的暫存 PDF"
                  >
                    清除雲端 PDF 暫存
                  </button>
                </>
              )}
              <button
                id="btn-test-ai"
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleTest}
                disabled={testing}
              >
                {testing ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
                測試連線
              </button>
            </div>
          </div>

          <div className="notice-banner info" style={{ marginBottom: 16 }}>
            <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>推薦使用 Google Gemini API：</strong>
              可於 Google AI Studio（<code>aistudio.google.com/apikey</code>）免費申請個人 API Key，支援直接上傳最高 <strong>2GB 長時數 .m4a／.mp3／.wav 錄音檔</strong>與 PDF 原生讀取；亦支援切換為自架／OpenAI 相容伺服器進行即時與會後轉譯。
            </div>
          </div>

          <div className="notice-banner warning" style={{ marginBottom: 16 }}>
            <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>機密會議請勿使用免費金鑰：</strong>
              依 Google 條款，免費額度送出的內容可能用於改善產品並由人工審閱，不應提交機密或個人資料。處理機關未公開資料時，請改用已啟用付費的專案金鑰，或切換為機關內網自架 OpenAI 相容服務。
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="ai-provider">AI 服務供應商</label>
              <select
                id="ai-provider"
                value={settings.provider}
                onChange={(e) => updateSettings({ provider: e.target.value as AIProvider })}
              >
                <option value="gemini">Google Gemini API（推薦：直傳 2GB 全格式長音檔與 PDF）</option>
                <option value="openai-compatible">OpenAI / 機關內網自架相容 API（支援即時與會後轉譯）</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="api-key-storage">金鑰保存方式（資安控管）</label>
              <select
                id="api-key-storage"
                value={settings.apiKeyStorage || 'local'}
                onChange={(e) => {
                  const mode = e.target.value as ApiKeyStorageMode
                  updateSettings({ apiKeyStorage: mode })
                  onNotify(
                    mode === 'session'
                      ? '已切換為「僅限本次分頁」：金鑰已從本機硬碟移除，關閉分頁即清除'
                      : '已切換為「保存於本機瀏覽器」'
                  )
                }}
              >
                <option value="local">保存於本機瀏覽器（個人筆電／平板）</option>
                <option value="session">僅限本次分頁（共用會議室電腦推薦，關閉即清）</option>
              </select>
            </div>

            {settings.provider === 'gemini' ? (
              <>
                <div className="field">
                  <label htmlFor="gemini-model">Gemini 模型（忙碌、額度用盡或停用時會自動切換其他模型）</label>
                  <select
                    id="gemini-model"
                    value={settings.geminiModel}
                    onChange={(e) => updateSettings({ geminiModel: e.target.value })}
                  >
                    {modelOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field full">
                  <label htmlFor="gemini-key">Gemini API Key</label>
                  <input
                    id="gemini-key"
                    type="password"
                    value={settings.geminiApiKey}
                    onChange={(e) => updateSettings({ geminiApiKey: e.target.value })}
                    placeholder="貼上以 AQ. 或 AIza 開頭的 Gemini API Key..."
                    autoComplete="off"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label htmlFor="openai-model">模型名稱</label>
                  <input
                    id="openai-model"
                    value={settings.openaiModel}
                    onChange={(e) => updateSettings({ openaiModel: e.target.value })}
                    placeholder="gpt-6-luna / gpt-6.1-terra / qwen2.5"
                  />
                </div>
                <div className="field">
                  <label htmlFor="openai-base">API Base URL</label>
                  <input
                    id="openai-base"
                    value={settings.openaiBaseUrl}
                    onChange={(e) => updateSettings({ openaiBaseUrl: e.target.value })}
                    placeholder="https://api.openai.com/v1"
                  />
                </div>
                <div className="field full">
                  <label htmlFor="openai-key">API Key</label>
                  <input
                    id="openai-key"
                    type="password"
                    value={settings.openaiApiKey}
                    onChange={(e) => updateSettings({ openaiApiKey: e.target.value })}
                    placeholder="sk-..."
                    autoComplete="off"
                  />
                </div>
              </>
            )}
          </div>

          {testResult && (
            <div
              className={`notice-banner ${testResult.ok ? 'success' : 'error'}`}
              style={{ marginTop: 14 }}
            >
              {testResult.msg}
            </div>
          )}
        </section>

        {/* Recording, Display & Export Preferences */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <Mic size={18} />
                錄音收音、顯示主題與匯出偏好
              </h2>
              <p className="card-subtitle">
                針對大型會議室遠距收音、昏暗投影簡報室，以及公部門橫向 Word 表格進行最佳化。
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshMics()}>
              <RefreshCw size={13} />
              重新偵測麥克風
            </button>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="mic-device-select">指定錄音麥克風</label>
              <select
                id="mic-device-select"
                value={settings.micDeviceId || ''}
                onChange={(e) => updateSettings({ micDeviceId: e.target.value })}
              >
                <option value="">系統預設麥克風</option>
                {mics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="theme-select">
                <Moon size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                介面顯示主題
              </label>
              <select
                id="theme-select"
                value={settings.theme || 'light'}
                onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}
              >
                <option value="light">日間紙本淺色（預設）</option>
                <option value="dark">簡報室深色護眼（投影暗室推薦）</option>
                <option value="system">跟隨作業系統自動切換</option>
              </select>
            </div>

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginTop: 6 }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.farFieldMode)}
                  onChange={(e) => updateSettings({ farFieldMode: e.target.checked })}
                />
                <span>
                  <strong>會議室遠場收音模式</strong>（關閉瀏覽器過度降噪與回音消除，保留遠處委員發言）
                </span>
              </label>
            </div>

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginTop: 6 }}>
                <input
                  type="checkbox"
                  checked={settings.docxLandscape ?? true}
                  onChange={(e) => updateSettings({ docxLandscape: e.target.checked })}
                />
                <span>
                  <strong>Word 匯出採 A4 橫向排版</strong>（6 欄審查意見對照表更寬敞，自動附頁尾頁碼）
                </span>
              </label>
            </div>
          </div>
        </section>

        {/* Storage Quota & Media Cleanup */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <HardDrive size={18} />
                本機儲存空間監控與音檔瘦身
              </h2>
              <p className="card-subtitle">
                監控瀏覽器 IndexedDB 配額，可隨時清除已完成轉譯的舊錄音／PDF 釋放空間，同時完整保留逐字稿、審查意見與對照表。
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshStorage()}>
              <RefreshCw size={13} />
              更新用量
            </button>
          </div>

          {storageInfo && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span>
                    已使用 <strong>{formatFileSize(storageInfo.usageBytes)}</strong>
                    {storageInfo.quotaBytes > 0 ? ` ／ 配額 ${formatFileSize(storageInfo.quotaBytes)}（${storagePercent}%）` : ''}
                    {storageInfo.persisted === true ? ' · 已啟用永久儲存保護' : ''}
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>
                    媒體檔合計：{formatFileSize(storageInfo.totalMediaBytes)}
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill"
                    style={{
                      width: `${Math.max(storagePercent, storageInfo.totalMediaBytes > 0 ? 2 : 0)}%`,
                      background: storagePercent >= 85 ? 'var(--danger)' : undefined,
                    }}
                  />
                </div>
              </div>

              {Object.keys(storageInfo.byMeeting).length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {meetings
                    .filter((m) => storageInfo.byMeeting[m.id])
                    .map((m) => {
                      const info = storageInfo.byMeeting[m.id]
                      const bytes = info.audioBytes + info.pdfBytes
                      return (
                        <div key={m.id} className="audio-segment-row" style={{ padding: '8px 12px' }}>
                          <div style={{ flex: 1, minWidth: 180 }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{m.title}</div>
                            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                              錄音 {info.audioCount} 檔（{formatFileSize(info.audioBytes)}）· PDF {info.pdfCount} 份（{formatFileSize(info.pdfBytes)}）· 共 {formatFileSize(bytes)}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            disabled={isRecording}
                            onClick={() => void handleClearMeetingMedia(m.id, m.title)}
                          >
                            <Trash2 size={12} />
                            清音檔／PDF（留文字）
                          </button>
                        </div>
                      )
                    })}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Domain Glossary */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <BookMarked size={18} />
                工程與公部門審查專業術語詞庫（{glossary.length} 筆）
              </h2>
              <p className="card-subtitle">
                已預先依據你的會議錄音特徵載入常用詞彙。即時字幕與 AI 精修都會自動修正「常見誤辨字」為正確術語。
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleRestoreGlossary}>
              <RotateCcw size={14} />
              還原預設詞庫
            </button>
          </div>

          <div className="form-grid" style={{ marginBottom: 14 }}>
            <div className="field">
              <label htmlFor="term-name">正確專業術語</label>
              <input
                id="term-name"
                value={newTerm}
                onChange={(e) => setNewTerm(e.target.value)}
                placeholder="例：服務水準、槽化、標誌標線號誌設置規則"
              />
            </div>
            <div className="field">
              <label htmlFor="term-aliases">常見同音誤辨（以逗號分隔）</label>
              <input
                id="term-aliases"
                value={newAliases}
                onChange={(e) => setNewAliases(e.target.value)}
                placeholder="例：人行總股, 加68"
              />
            </div>
            <div className="field">
              <label htmlFor="term-cat">分類</label>
              <input
                id="term-cat"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                placeholder="機關單位 / 法規標準 / 工程標的"
              />
            </div>
            <div className="field">
              <label htmlFor="term-note">補充說明（選填）</label>
              <input
                id="term-note"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="例：114 年最新版本"
              />
            </div>
          </div>

          <button
            id="btn-add-glossary"
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ marginBottom: 16 }}
            onClick={handleAddTerm}
          >
            <Plus size={14} />
            新增術語詞條
          </button>

          <div className="glossary-grid">
            {glossary.map((item) => (
              <div key={item.id} className="glossary-item">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{item.term}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--accent)', marginTop: 2 }}>{item.category}</div>
                  {item.contextAliases && item.contextAliases.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      僅供 AI 依上下文判斷：{item.contextAliases.join('、')}
                    </div>
                  )}
                  {item.aliases.length > 0 && (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 3 }}>
                      誤辨校正：{item.aliases.join('、')}
                    </div>
                  )}
                  {item.note && (
                    <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', marginTop: 2 }}>
                      {item.note}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => handleDeleteTerm(item.id)}
                  aria-label={`刪除 ${item.term}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Cross-Device Backup & Local Data */}
        <section className="surface-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <Database size={18} />
                本機備份、加密與還原
              </h2>
              <p className="card-subtitle">
                完整備份會把會議紀錄、錄音、PDF、詞庫與名單打包下載（不含 AI 金鑰）。若需透過隨身碟或雲端傳送機密會議，可填入密碼以瀏覽器原生 AES-256-GCM 加密為 <code>.mbbackup</code> 檔。
              </p>
            </div>
          </div>

          <div className="field" style={{ maxWidth: 420, marginBottom: 14 }}>
            <label htmlFor="backup-password">
              <Lock size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
              備份加密密碼（選填；留空則匯出標準 .zip）
            </label>
            <input
              id="backup-password"
              type="password"
              value={backupPassword}
              onChange={(e) => setBackupPassword(e.target.value)}
              placeholder="輸入密碼將以 AES-256-GCM 加密匯出..."
              autoComplete="new-password"
            />
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              id="btn-backup-all"
              type="button"
              className="btn btn-primary"
              disabled={backupStage !== null || isRecording}
              onClick={() => void handleFullBackup(null)}
            >
              {backupStage !== null ? <Loader2 size={15} className="spin" /> : backupPassword.trim() ? <Lock size={15} /> : <Download size={15} />}
              {backupPassword.trim() ? '加密備份全部會議 (.mbbackup)' : '完整備份全部會議 (.zip)'}
            </button>
            <button
              id="btn-backup-current"
              type="button"
              className="btn btn-secondary"
              disabled={backupStage !== null || isRecording}
              onClick={() => void handleFullBackup(activeMeeting.id)}
            >
              <Download size={15} />
              只備份目前這場會議
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                exportFullBackupJson(meetings, glossary)
                onNotify('已下載 JSON 備份檔（不含音檔與 PDF）')
              }}
            >
              <Download size={15} />
              匯出文字備份 (.json)
            </button>

            <input
              ref={backupInputRef}
              type="file"
              accept=".zip,.json,.mbbackup"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleBackupFileChange(file)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={backupStage !== null || isRecording}
              onClick={() => backupInputRef.current?.click()}
            >
              <Upload size={15} />
              還原備份 (.zip / .mbbackup / .json)
            </button>

            <button type="button" className="btn btn-ghost" onClick={onResetDemos}>
              <RotateCcw size={15} />
              重新載入虛構範例會議
            </button>
          </div>

          {pendingEncryptedFile && (
            <div className="correction-box" style={{ marginTop: 14 }}>
              <Lock size={15} style={{ flexShrink: 0 }} />
              <span>解密「{pendingEncryptedFile.name}」：</span>
              <input
                type="password"
                aria-label="備份解密密碼"
                className="input-inline"
                style={{ width: 200 }}
                value={restorePassword}
                onChange={(e) => setRestorePassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && restorePassword.trim()) {
                    void handleBackupFileChange(pendingEncryptedFile, restorePassword)
                  }
                }}
                placeholder="輸入解密密碼..."
              />
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={!restorePassword.trim() || backupStage !== null}
                onClick={() => void handleBackupFileChange(pendingEncryptedFile, restorePassword)}
              >
                解密並還原
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  setPendingEncryptedFile(null)
                  setRestorePassword('')
                }}
              >
                取消
              </button>
            </div>
          )}

          {isRecording && (
            <div className="notice-banner info" style={{ marginTop: 14 }}>錄音進行中，結束錄音後才能備份或還原。</div>
          )}
          {backupStage && (
            <div className="notice-banner info" role="status" style={{ marginTop: 14 }}>{backupStage}</div>
          )}
          {backupResult && (
            <div id="backup-result" className={`notice-banner ${backupResult.ok ? 'success' : 'error'}`} style={{ marginTop: 14 }}>
              {backupResult.msg}
            </div>
          )}

          {/* Shared PC Wipe Control */}
          <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-subtle)' }}>
            {!confirmClearAll ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--danger)' }}
                disabled={isRecording}
                onClick={() => setConfirmClearAll(true)}
              >
                <ShieldAlert size={14} />
                清除此裝置所有會議、錄音與 API 金鑰（共用電腦離開前使用）
              </button>
            ) : (
              <div className="notice-banner error" role="alert" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ flex: 1, minWidth: 220 }}>
                  確定要永久清除這台瀏覽器內的所有會議紀錄、錄音、PDF 與 API 金鑰嗎？此動作無法復原，請先確認已下載備份。
                </span>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setConfirmClearAll(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-xs"
                  onClick={() => {
                    setConfirmClearAll(false)
                    void onClearAllLocalData()
                  }}
                >
                  確認全部清除
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
