import {
  ArrowRight,
  BookmarkPlus,
  Check,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  DEFAULT_PARTICIPANTS,
  loadParticipantPresets,
  saveParticipantPresets,
} from '../db/database'
import { hasConfiguredAIKey, suggestSpeakerMerges } from '../services/aiService'
import type {
  AISettings,
  AudioSegmentRecord,
  Meeting,
  Participant,
  ParticipantPreset,
  SpeakerRole,
} from '../types/meeting'
import { generateId } from '../utils/format'
import { type SpeakerMerge, renameSpeakers, speakerSnapshot } from '../utils/speakers'

interface ParticipantsModalProps {
  meeting: Meeting
  audioSegments: AudioSegmentRecord[]
  settings: AISettings
  initialTab?: 'roster' | 'rename'
  onUpdateMeeting: (updater: (prev: Meeting) => Meeting) => void
  onNotify: (msg: string) => void
  onClose: () => void
}

const ROLES: SpeakerRole[] = [
  '審查委員',
  '主席／長官',
  '業務單位',
  '我方團隊',
  '團隊旁白',
  '未指定',
]

export function ParticipantsModal({
  meeting,
  audioSegments,
  settings,
  initialTab = 'roster',
  onUpdateMeeting,
  onNotify,
  onClose,
}: ParticipantsModalProps) {
  const [tab, setTab] = useState<'roster' | 'rename'>(initialTab)
  const [presets, setPresets] = useState<ParticipantPreset[]>(() => loadParticipantPresets())
  const [presetNameInput, setPresetNameInput] = useState('')
  const [termsDraft, setTermsDraft] = useState<string | null>(null)
  const [bulkInput, setBulkInput] = useState('')

  // Rename state keyed by original speaker name
  const [renameTargets, setRenameTargets] = useState<Record<string, string>>({})
  const [renameRoles, setRenameRoles] = useState<Record<string, SpeakerRole | ''>>({})

  const participants: Participant[] = useMemo(
    () => (meeting.participants && meeting.participants.length > 0 ? meeting.participants : DEFAULT_PARTICIPANTS),
    [meeting.participants]
  )
  const expectedCount = meeting.expectedParticipantCount ?? participants.length

  // Collect all distinct speakers currently present in transcript + questions
  const detectedSpeakers = useMemo(() => {
    const map = new Map<
      string,
      { name: string; transcriptCount: number; questionCount: number; role: SpeakerRole }
    >()
    for (const t of meeting.transcript) {
      const key = t.speaker.trim() || '未具名發言人'
      const cur = map.get(key) || {
        name: key,
        transcriptCount: 0,
        questionCount: 0,
        role: t.role,
      }
      cur.transcriptCount += 1
      map.set(key, cur)
    }
    for (const q of meeting.questions) {
      const key = q.speaker.trim() || '審查委員'
      const cur = map.get(key) || {
        name: key,
        transcriptCount: 0,
        questionCount: 0,
        role: '審查委員',
      }
      cur.questionCount += 1
      map.set(key, cur)
    }
    return Array.from(map.values())
  }, [meeting.transcript, meeting.questions])

  const [mergeStage, setMergeStage] = useState<string | null>(null)
  const [mergeResult, setMergeResult] = useState<{ merges: SpeakerMerge[]; usedVoice: boolean } | null>(null)
  const [mergeError, setMergeError] = useState('')
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  const [undoMerge, setUndoMerge] = useState<{ restore: (current: Meeting) => Meeting } | null>(null)

  const handleSuggestMerges = async () => {
    setMergeError('')
    setMergeResult(null)
    setSkipped(new Set())
    setMergeStage('準備中...')
    try {
      setMergeResult(await suggestSpeakerMerges({ meeting, audioSegments, settings, onProgress: setMergeStage }))
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : '比對失敗')
    } finally {
      setMergeStage(null)
    }
  }

  const handleApplyMerges = () => {
    const names = new Map<string, string>()
    for (const m of mergeResult?.merges ?? []) {
      if (!skipped.has(m.to)) for (const from of m.from) names.set(from, m.to)
    }
    if (!names.size) return
    setUndoMerge({ restore: speakerSnapshot(meeting) })
    onUpdateMeeting((prev) => {
      const roles = new Map<string, SpeakerRole>()
      for (const to of new Set(names.values())) {
        const role = prev.participants?.find((p) => p.name === to)?.role ?? prev.transcript.find((t) => t.speaker === to)?.role
        if (role) roles.set(to, role)
      }
      return renameSpeakers(prev, names, roles)
    })
    setMergeResult(null)
    onNotify(`已合併 ${names.size} 個重複的發言人名稱`)
  }

  const setTerms = (text: string) =>
    onUpdateMeeting((prev) => ({
      ...prev,
      terms: text.split(/[,，、\n]+/).map((t) => t.trim()).filter(Boolean),
      updatedAt: Date.now(),
    }))

  const commitParticipants = (nextList: Participant[], nextExpected?: number) => {
    onUpdateMeeting((prev) => ({
      ...prev,
      participants: nextList,
      expectedParticipantCount:
        nextExpected !== undefined ? nextExpected : Math.max(nextList.length, prev.expectedParticipantCount || 0),
      updatedAt: Date.now(),
    }))
  }

  const handleUpdateParticipant = (id: string, patch: Partial<Participant>) => {
    const next = participants.map((p) => (p.id === id ? { ...p, ...patch } : p))
    commitParticipants(next, expectedCount)
  }

  const handleAddParticipant = () => {
    const newItem: Participant = {
      id: generateId('p'),
      name: `審查委員 ${participants.filter((p) => p.role === '審查委員').length + 1}`,
      role: '審查委員',
      voiceHint: '',
    }
    const next = [...participants, newItem]
    commitParticipants(next, Math.max(expectedCount, next.length))
  }

  const handleDeleteParticipant = (id: string) => {
    const next = participants.filter((p) => p.id !== id)
    commitParticipants(next, Math.max(1, next.length))
  }

  const handleBulkAdd = () => {
    const names = bulkInput
      .split(/[,，、\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!names.length) return

    const added: Participant[] = names.map((raw) => {
      let role: SpeakerRole = '審查委員'
      if (/主席|局長|副局|科長|處長|署長|副總|長官/.test(raw)) role = '主席／長官'
      else if (/旁白/.test(raw)) role = '團隊旁白'
      else if (/我方|團隊|顧問|主持人|組/.test(raw)) role = '我方團隊'
      else if (/承辦|業務|科員/.test(raw)) role = '業務單位'
      return {
        id: generateId('p'),
        name: raw,
        role,
        voiceHint: '',
      }
    })
    const next = [...participants, ...added]
    commitParticipants(next, Math.max(expectedCount, next.length))
    setBulkInput('')
    onNotify(`已快速加入 ${added.length} 位與會者！`)
  }

  const handleApplyPreset = (preset: ParticipantPreset) => {
    const cloned = preset.participants.map((p) => ({ ...p, id: generateId('p') }))
    onUpdateMeeting((prev) => ({
      ...prev,
      participants: cloned,
      expectedParticipantCount: preset.expectedCount,
      ...(preset.terms?.length ? { terms: [...new Set([...(prev.terms || []), ...preset.terms])] } : {}),
      location: prev.location || preset.location || '',
      meetingType: preset.meetingType ?? prev.meetingType,
      updatedAt: Date.now(),
    }))
    setTermsDraft(null)
    onNotify(`已套用名單範本「${preset.name}」`)
  }

  const handleSavePreset = () => {
    const name = presetNameInput.trim() || `${meeting.meetingType}常用名單 (${participants.length}人)`
    const newPreset: ParticipantPreset = {
      id: generateId('preset'),
      name,
      expectedCount,
      participants: participants.map((p) => ({ ...p })),
      terms: meeting.terms,
      location: meeting.location,
      meetingType: meeting.meetingType,
    }
    const updated = [newPreset, ...presets]
    setPresets(updated)
    saveParticipantPresets(updated)
    setPresetNameInput('')
    onNotify(`已儲存常用名單範本「${name}」`)
  }

  const handleDeletePreset = (id: string) => {
    const updated = presets.filter((p) => p.id !== id)
    setPresets(updated)
    saveParticipantPresets(updated)
  }

  const handleBatchRename = (oldName: string) => {
    const newName = (renameTargets[oldName] || '').trim()
    if (!newName || newName === oldName) {
      onNotify('請輸入不同的新名稱')
      return
    }
    const chosenRole = renameRoles[oldName] || ''
    setUndoMerge({ restore: speakerSnapshot(meeting) })

    onUpdateMeeting((prev) => {
      const updatedTranscript = prev.transcript.map((t) =>
        t.speaker === oldName
          ? { ...t, speaker: newName, ...(chosenRole ? { role: chosenRole } : {}) }
          : t
      )
      const updatedQuestions = prev.questions.map((q) =>
        q.speaker === oldName
          ? {
              ...q,
              speaker: newName,
              spokenReplyDraft: q.spokenReplyDraft
                ? q.spokenReplyDraft.split(oldName).join(newName)
                : q.spokenReplyDraft,
            }
          : q
      )

      const curRoster =
        prev.participants && prev.participants.length > 0 ? prev.participants : DEFAULT_PARTICIPANTS
      const hasNew = curRoster.some((p) => p.name === newName)
      const nextRoster = curRoster.map((p) =>
        p.name === oldName
          ? { ...p, name: newName, ...(chosenRole ? { role: chosenRole } : {}) }
          : p
      )
      if (!hasNew && !curRoster.some((p) => p.name === oldName)) {
        nextRoster.push({
          id: generateId('p'),
          name: newName,
          role: (chosenRole || '審查委員') as SpeakerRole,
          voiceHint: '',
        })
      }

      return {
        ...prev,
        transcript: updatedTranscript,
        questions: updatedQuestions,
        participants: nextRoster,
        updatedAt: Date.now(),
      }
    })

    setRenameTargets((prev) => {
      const copy = { ...prev }
      delete copy[oldName]
      return copy
    })
    onNotify(`已將整場會議中的「${oldName}」全數批次更名為「${newName}」！`)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 740 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 className="card-title" style={{ fontSize: 18 }}>
              <Users size={19} />
              與會名單設定與人聲語者管理
            </h2>
            <p className="card-subtitle">
              事前設定預計人數與名單（含聲音特徵），可大幅提升 AI 音訊聲紋辨識準確率，並開啟現場單鍵快選與會後批次更名。
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="關閉">
            <X size={18} />
          </button>
        </div>

        <div className="filter-pills">
          <button
            id="modal-tab-roster"
            type="button"
            className={`filter-pill ${tab === 'roster' ? 'active' : ''}`}
            onClick={() => setTab('roster')}
          >
            會前與會名單（{participants.length} 人）
          </button>
          <button
            id="modal-tab-rename"
            type="button"
            className={`filter-pill ${tab === 'rename' ? 'active' : ''}`}
            onClick={() => setTab('rename')}
          >
            會後一鍵批次更名語者（{detectedSpeakers.length} 位）
          </button>
        </div>

        {tab === 'roster' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Expected count + Quick preset bar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <label htmlFor="expected-count-input" style={{ fontSize: 13, fontWeight: 700 }}>
                  本場預計出席人數：
                </label>
                <input
                  id="expected-count-input"
                  type="number"
                  min={1}
                  max={50}
                  className="input-inline"
                  style={{ width: 68, textAlign: 'center', fontWeight: 700 }}
                  value={expectedCount}
                  onChange={(e) => {
                    const num = Math.max(1, Math.min(50, Number(e.target.value) || 1))
                    commitParticipants(participants, num)
                  }}
                />
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  人（AI 轉譯將依此人數上限防止過度拆分語者）
                </span>
              </div>
              <button
                id="btn-add-participant"
                type="button"
                className="btn btn-primary btn-xs"
                onClick={handleAddParticipant}
              >
                <Plus size={13} />
                新增與會者
              </button>
            </div>

            {/* Bulk quick paste */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                id="input-bulk-participants"
                className="input-inline"
                style={{ flex: 1, minWidth: 220 }}
                value={bulkInput}
                onChange={(e) => setBulkInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleBulkAdd()
                }}
                placeholder="快速一次新增多人（逗號分隔，例：王科長, 陳委員, 林委員, 張副總）..."
              />
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleBulkAdd}>
                <UserPlus size={14} />
                批次加入
              </button>
            </div>

            {/* Participant list */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {participants.map((p, idx) => (
                <div key={p.id} className="participant-edit-row">
                  <span className="shortcut-key" title={`會議現場按數字鍵 ${idx + 1} 或直接點擊快選`}>
                    {idx + 1}
                  </span>
                  <input
                    className="input-inline"
                    style={{ width: 130, fontWeight: 600 }}
                    value={p.name}
                    placeholder="姓名／稱謂"
                    onChange={(e) => handleUpdateParticipant(p.id, { name: e.target.value })}
                  />
                  <select
                    className="select-inline"
                    style={{ width: 118 }}
                    value={p.role}
                    onChange={(e) =>
                      handleUpdateParticipant(p.id, { role: e.target.value as SpeakerRole })
                    }
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input-inline"
                    style={{ flex: 1, minWidth: 160 }}
                    value={p.voiceHint || ''}
                    placeholder="聲音／專長提示（如：男聲、交通專家、低聲旁白）"
                    onChange={(e) => handleUpdateParticipant(p.id, { voiceHint: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => handleDeleteParticipant(p.id)}
                    aria-label={`移除 ${p.name}`}
                    disabled={participants.length <= 1}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>

            <div className="field">
              <label htmlFor="meeting-terms">本場／機關常用詞（以頓號或逗號分隔，會一起存入範本）</label>
              <input
                id="meeting-terms"
                value={termsDraft ?? (meeting.terms || []).join('、')}
                onChange={(e) => setTermsDraft(e.target.value)}
                onBlur={() => {
                  if (termsDraft !== null) setTerms(termsDraft)
                  setTermsDraft(null)
                }}
                placeholder="例：機關簡稱、計畫名稱、路名、委員常用術語"
              />
            </div>

            {/* Presets Section */}
            <div
              style={{
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-secondary)' }}>
                機關／會議範本（一鍵套用名單、常用詞、地點與會議類型）
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {presets.map((pr) => (
                  <div
                    key={pr.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      background: 'var(--bg-subtle)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '3px 6px 3px 10px',
                    }}
                  >
                    <button
                      type="button"
                      style={{
                        border: 'none',
                        background: 'transparent',
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: 'var(--accent-ink)',
                        padding: 0,
                      }}
                      onClick={() => handleApplyPreset(pr)}
                    >
                      {pr.name}
                    </button>
                    {presets.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        style={{ padding: 2 }}
                        onClick={() => handleDeletePreset(pr.id)}
                        aria-label={`刪除範本 ${pr.name}`}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="input-inline"
                  style={{ flex: 1, minWidth: 200 }}
                  value={presetNameInput}
                  onChange={(e) => setPresetNameInput(e.target.value)}
                  placeholder="輸入範本名稱（例：某局處期末審查）..."
                />
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleSavePreset}>
                  <BookmarkPlus size={14} />
                  存為常用範本
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="notice-banner info">
              <RefreshCw size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                當 AI 音訊轉譯先暫時標記為「審查委員 A／1」時，聽完幾秒原音確認是哪位委員後，在此輸入真實姓名，即可<strong>一次將整場會議的逐字稿與審查意見對照表同步更名</strong>！
              </div>
            </div>

            {detectedSpeakers.length > 1 && (
              <div className="correction-box" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <strong>AI 找出同一人的不同名稱</strong>
                  <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                    使用 Gemini 時會傳送每位發言人約 16 秒的聲音片段來比對。結果由你確認後才會合併。
                  </div>
                </div>
                <button
                  id="btn-suggest-merge"
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={mergeStage !== null || !hasConfiguredAIKey(settings)}
                  onClick={() => void handleSuggestMerges()}
                >
                  {mergeStage !== null ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {mergeStage ?? '開始比對'}
                </button>
                {undoMerge && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      onUpdateMeeting(undoMerge.restore)
                      setUndoMerge(null)
                      onNotify('已復原合併前的發言人名稱')
                    }}
                  >
                    復原上次合併
                  </button>
                )}
              </div>
            )}
            {mergeError && <div className="notice-banner error">{mergeError}</div>}
            {mergeResult && !mergeResult.merges.length && (
              <div className="notice-banner success">沒有找到需要合併的名稱。</div>
            )}
            {mergeResult && mergeResult.merges.length > 0 && (
              <div id="merge-suggestions">
                {!mergeResult.usedVoice && (
                  <div className="notice-banner warning">這次沒有可用的錄音，只依文字推測，請特別留意。</div>
                )}
                {mergeResult.merges.map((m) => (
                  <label key={m.to} className="check-row" style={{ cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={!skipped.has(m.to)}
                      onChange={(e) =>
                        setSkipped((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) next.delete(m.to)
                          else next.add(m.to)
                          return next
                        })
                      }
                    />
                    <span style={{ flex: 1, fontSize: 13.5 }}>
                      {m.from.join('、')} → <strong>{m.to}</strong>
                      <span style={{ display: 'block', fontSize: 12.5, color: 'var(--ink-muted)' }}>{m.reason}</span>
                    </span>
                  </label>
                ))}
                <button type="button" id="btn-apply-merge" className="btn btn-primary btn-sm" onClick={handleApplyMerges}>
                  合併勾選的名稱
                </button>
              </div>
            )}

            {detectedSpeakers.length === 0 ? (
              <div className="empty-state">
                <Users size={26} />
                <h3>本場會議尚未有逐字稿或提問語者</h3>
                <p>開始錄音、手動輸入或匯入音檔轉譯後，所有出現過的語者都會自動列在此處方便批次更名。</p>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {detectedSpeakers.map((sp) => (
                  <div
                    key={sp.name}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--bg-canvas)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ minWidth: 150 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>{sp.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        逐字稿 {sp.transcriptCount} 段 · 意見 {sp.questionCount} 條
                      </div>
                    </div>
                    <ArrowRight size={15} style={{ color: 'var(--ink-muted)' }} />
                    <input
                      list={`roster-options-${sp.name}`}
                      className="input-inline"
                      style={{ flex: 1, minWidth: 140 }}
                      value={renameTargets[sp.name] ?? ''}
                      onChange={(e) =>
                        setRenameTargets((prev) => ({ ...prev, [sp.name]: e.target.value }))
                      }
                      placeholder="輸入真實姓名或選擇名單..."
                    />
                    <datalist id={`roster-options-${sp.name}`}>
                      {participants.map((p) => (
                        <option key={p.id} value={p.name} />
                      ))}
                    </datalist>
                    <select
                      className="select-inline"
                      style={{ width: 110 }}
                      value={renameRoles[sp.name] ?? ''}
                      onChange={(e) =>
                        setRenameRoles((prev) => ({
                          ...prev,
                          [sp.name]: e.target.value as SpeakerRole | '',
                        }))
                      }
                    >
                      <option value="">角色不變</option>
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      onClick={() => handleBatchRename(sp.name)}
                    >
                      <Check size={13} />
                      批次更名
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
