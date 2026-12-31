import {
  BookMarked,
  CheckCircle2,
  Database,
  Download,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { DEFAULT_GLOSSARY, db, saveAISettings } from '../db/database'
import type { AIProvider, AISettings, GlossaryTerm, Meeting } from '../types/meeting'
import { fetchAvailableGeminiModels, testAIConnection } from '../services/aiService'
import { type RestoreResult, createFullBackup } from '../services/backupService'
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
  onRestoreBackup: (file: File, onProgress: (message: string) => void) => Promise<RestoreResult>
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
  const backupInputRef = useRef<HTMLInputElement | null>(null)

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
      const { blob, fileName } = await createFullBackup(meetingId, setBackupStage)
      downloadBlob(blob, fileName, 10 * 60_000)
      setBackupResult({
        ok: true,
        msg: `已產生「${fileName}」（${formatFileSize(blob.size)}）。請確認檔案已出現在下載資料夾，再清除 App 內的任何資料。`,
      })
    } catch (err) {
      setBackupResult({ ok: false, msg: `備份失敗：${err instanceof Error ? err.message : '未知錯誤'}` })
    } finally {
      setBackupStage(null)
    }
  }

  const handleBackupFileChange = async (file: File) => {
    setBackupResult(null)
    setBackupStage('讀取備份檔...')
    try {
      const { restored, keptNewer, files } = await onRestoreBackup(file, setBackupStage)
      setBackupResult({
        ok: true,
        msg: `已還原 ${restored} 場會議、${files} 個錄音或書面檔案。${
          keptNewer ? `另有 ${keptNewer} 場因本機內容較新而保留原樣；若要改用備份版本，請先刪除該會議再還原。` : ''
        }`,
      })
    } catch (err) {
      setBackupResult({
        ok: false,
        msg: `還原失敗，本機資料未變更：${err instanceof SyntaxError ? '檔案格式不正確' : err instanceof Error ? err.message : '未知錯誤'}`,
      })
    } finally {
      setBackupStage(null)
    }
  }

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
                金鑰僅儲存在你的瀏覽器本機，以未加密方式保存，請勿在共用電腦上填入。使用 AI 功能時，音檔、逐字稿與書面資料會直接傳送給你選擇的 AI 服務。不填金鑰仍可使用免費即時字幕、手動紀錄與 Word／Excel 匯出。
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {settings.provider === 'gemini' && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleDetectModels}
                  disabled={loadingModels || !settings.geminiApiKey.trim()}
                >
                  {loadingModels ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                  偵測可用模型
                </button>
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
              可於 Google AI Studio（<code>aistudio.google.com/apikey</code>）免費申請個人 API Key，支援直接上傳最高 <strong>2GB 長時數 .m4a／.mp3／.wav 錄音檔</strong>進行高精度台灣用語轉譯與委員提問抽取！
            </div>
          </div>

          <div className="notice-banner warning" style={{ marginBottom: 16 }}>
            <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>機密會議請勿使用免費金鑰：</strong>
              依 Google 條款，免費額度送出的內容可能用於改善產品並由人工審閱，不應提交機密或個人資料。處理機關未公開資料時，請改用已啟用付費的專案金鑰或機關核可的服務。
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
                <option value="gemini">Google Gemini API（推薦：直傳 2GB 全格式長音檔）</option>
                <option value="openai-compatible">OpenAI / 自架相容 API（會後轉譯與文字整理）</option>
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
                <div className="field">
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
                本機備份與還原
              </h2>
              <p className="card-subtitle">
                完整備份會把會議紀錄、錄音、PDF、詞庫與名單存成一個 .zip 檔，下載到這台裝置，不會上傳到任何地方。檔案未加密且不含 AI 金鑰，後續如何交付請依資安規定由人員判斷。
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              id="btn-backup-all"
              type="button"
              className="btn btn-primary"
              disabled={backupStage !== null || isRecording}
              onClick={() => void handleFullBackup(null)}
            >
              {backupStage !== null ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
              完整備份全部會議 (.zip)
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
              匯出文字備份 (.json，不含音檔與 PDF)
            </button>

            <input
              ref={backupInputRef}
              type="file"
              accept=".zip,.json"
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
              還原備份 (.zip / .json)
            </button>

            <button type="button" className="btn btn-ghost" onClick={onResetDemos}>
              <RotateCcw size={15} />
              重新載入虛構範例會議
            </button>
          </div>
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
        </section>
      </div>
    </div>
  )
}
