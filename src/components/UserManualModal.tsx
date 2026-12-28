import {
  BookOpen,
  Download,
  FileAudio,
  FileText,
  HelpCircle,
  Mic,
  Smartphone,
  Users,
  X,
} from 'lucide-react'
import { useState } from 'react'

interface UserManualModalProps {
  onClose: () => void
  onOpenInstallModal: () => void
}

type GuideSection = 'quickstart' | 'speakers' | 'audio' | 'export'

export function UserManualModal({ onClose, onOpenInstallModal }: UserManualModalProps) {
  const [section, setSection] = useState<GuideSection>('quickstart')

  const handleDownloadGuide = () => {
    const content = `# 議錄助手 MeetBrief 操作說明書

線上網址：https://andy0128syu.github.io/meetbrief-pwa/

## 1. 跨平台安裝（免商店審核）
- Windows / macOS / Linux：用 Chrome 或 Edge 開啟網址 → 點擊網址列右側「安裝應用程式」。
- iPhone / iPad：用 Safari 開啟網址 → 點底部「分享」→「加入主畫面」。
- Android：用 Chrome 開啟網址 → 右上角選單 →「安裝應用程式」。

## 2. 啟用雲端 AI 引擎（免費 Gemini API Key）
1. 前往 https://aistudio.google.com/apikey 建立免費個人 Gemini API Key。
2. 至「設定與詞庫」貼上 Key 並點「測試連線」（金鑰僅存於個人裝置本機）。

## 3. 與會名單設定、人聲分辨與批次更名
- 開會前點「與會名單」設定預計人數、姓名、角色與聲音特徵（如男聲／女聲／旁白），並可存為常用名單範本。
- 會議現場可直接點上方「發言人快選列」或按鍵盤數字鍵 1~9 即時切換發言人。
- 匯入音檔送 Gemini 轉譯時，AI 會自動依據名單與聲音特徵分辨不同與會者並標註真實姓名。
- 若 AI 先暫標「審查委員 A」，可點「批次更名」一次取代整場會議的逐字稿與對照表。

## 4. 會前準備 → 現場應對 → 會後匯出
- 會前：在「紀錄與匯出」底部貼上簡報或計畫書關鍵數據（事前參考資料）。
- 會中：點「開始即時錄音」（每分鐘自動分段本地存檔）→ 點「AI 精修＆抓取提問」→ 使用右側「口頭回覆小抄」逐題回覆並勾選已回覆。
- 會後：在「紀錄與匯出」直接微調「審查意見與辦理情形對照表」，一鍵離線匯出 Word (.docx)、Excel (.xlsx) 與 Markdown (.md)。
`
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = '議錄助手_MeetBrief_操作說明書.md'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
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
              <BookOpen size={19} />
              議錄助手 MeetBrief 操作說明書
            </h2>
            <p className="card-subtitle">
              純前端本地優先 PWA：所有錄音、逐字稿與 AI 金鑰皆保存於個人裝置，安全不外洩。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleDownloadGuide}>
              <Download size={13} />
              下載說明檔
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="關閉">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${section === 'quickstart' ? 'active' : ''}`}
            onClick={() => setSection('quickstart')}
          >
            <Smartphone size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            快速上手＆安裝
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'speakers' ? 'active' : ''}`}
            onClick={() => setSection('speakers')}
          >
            <Users size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            與會名單＆人聲分辨
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'audio' ? 'active' : ''}`}
            onClick={() => setSection('audio')}
          >
            <FileAudio size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            現場錄音＆音檔匯入
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'export' ? 'active' : ''}`}
            onClick={() => setSection('export')}
          >
            <FileText size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            對照表匯出＆FAQ
          </button>
        </div>

        {section === 'quickstart' && (
          <div className="manual-body">
            <h3>1. 三步驟開始使用</h3>
            <ol>
              <li>
                <strong>安裝到電腦／手機</strong>：支援 Windows、macOS、Linux、iPhone（Safari 加入主畫面）與 Android（Chrome 安裝應用程式）。
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ marginLeft: 8 }}
                  onClick={() => {
                    onClose()
                    onOpenInstallModal()
                  }}
                >
                  查看詳細安裝步驟
                </button>
              </li>
              <li>
                <strong>設定免費 AI 金鑰（選用但強烈建議）</strong>：前往 Google AI Studio（<code>aistudio.google.com/apikey</code>）申請免費個人 Gemini API Key，貼至「<strong>設定與詞庫</strong>」並點「<strong>測試連線</strong>」。未填金鑰仍可使用免費即時字幕、錄音備份與 Word／Excel 匯出。
              </li>
              <li>
                <strong>會前貼上簡報重點</strong>：在「<strong>紀錄與匯出</strong>」底部的「事前參考資料」貼上本案核心數據或最新法規年份，AI 生成口頭回覆小抄時就會精準引用！
              </li>
            </ol>

            <h3>2. 會議管理與移除</h3>
            <ul>
              <li>左側欄點「<strong>+ 開啟新會議</strong>」建立新案；滑鼠移上或直接點擊每筆會議右側的<strong>垃圾桶圖示</strong>即可進行防誤刪移除。</li>
              <li>點擊「本地會議紀錄」旁的「<strong>清除範例</strong>」可一次清掉內建範例會議。</li>
            </ul>
          </div>
        )}

        {section === 'speakers' && (
          <div className="manual-body">
            <h3>1. 會前設定預計人數與名單（提升 AI 人聲辨識率）</h3>
            <ul>
              <li>在「會議現場」或「匯入音檔」點擊 <strong>「與會名單」</strong>，填入預計出席人數及每位與會者的<strong>姓名、角色與聲音特徵</strong>（例如：<code>陳委員｜男聲、交通專家</code>、<code>林委員｜女聲、景觀</code>、<code>專案同事｜靠近麥克風低聲旁白</code>）。</li>
              <li>可將團隊固定班底存為<strong>常用名單範本</strong>（如「國土署審查」「內部工作會議」），下次開會一鍵套用，也支援用逗號一次貼上多人名單。</li>
            </ul>

            <h3>2. 現場免費字幕：單鍵快速點名切換</h3>
            <ul>
              <li>瀏覽器免費即時字幕本身不帶聲紋辨識，因此系統會把你設定好的與會名單做成錄音列下方的<strong>發言人快選膠囊列</strong>。</li>
              <li>現場誰拿起麥克風講話就點一下名字（電腦版沒在打字時直接按鍵盤 <code>1</code>～<code>9</code> 也可切換），即時逐字稿就會 100% 標上正確人名！</li>
            </ul>

            <h3>3. AI 音訊聲紋對齊 ＆ 會後一鍵批次更名</h3>
            <ul>
              <li>將錄音檔（或現場分段錄音）送交 Gemini 轉譯時，AI 會自動讀取這份名單與聲音特徵，依音色、男女聲與主席點名線索（如「請陳委員發言」）將聲音自動配對為真實姓名。</li>
              <li>若事後想把「審查委員 A」改成「黃委員」，打開「與會名單」→ 切換至<strong>「會後一鍵批次更名語者」</strong>，一次即可同步改完所有逐字稿與審查意見對照表。</li>
            </ul>
          </div>
        )}

        {section === 'audio' && (
          <div className="manual-body">
            <h3>
              <Mic size={15} style={{ verticalAlign: -2, marginRight: 5 }} />
              會議現場雙軌錄音與快速回覆
            </h3>
            <ol>
              <li>點擊紅色<strong>「開始即時錄音」</strong>：同步啟動免費中文即時字幕、<strong>每 60 秒自動分段存入本機 IndexedDB</strong>，以及手機防休眠鎖定。</li>
              <li>若同事低聲提醒資訊，在左下角速記框輸入後按<strong>「旁白」</strong>，AI 會自動將其整理為「團隊旁白線索」帶入口頭回覆建議。</li>
              <li>委員發言完畢時，點上方<strong>「AI 精修＆抓取提問」</strong>，自動拆解第 1～N 點意見、頁碼與法規年份到右側追蹤板。</li>
              <li>輪到團隊回應時，切換篩選至<strong>「待回覆」</strong>，點擊卡片的<strong>「生成回覆要點」</strong>直接照唸小抄，答完一題點一下標記<strong>「已回覆」</strong>，零漏答！</li>
            </ol>

            <h3>
              <FileAudio size={15} style={{ verticalAlign: -2, marginRight: 5 }} />
              匯入既有錄音檔（支援全格式與 2GB 長會議）
            </h3>
            <ul>
              <li>支援 <code>.m4a</code>（iPhone 語音備忘錄）、<code>.mp3</code>、<code>.wav</code>、<code>.ogg</code>、<code>.webm</code>、<code>.aac</code>、<code>.flac</code>、<code>.mp4</code> 等各式格式。</li>
              <li>可選擇「加入目前會議」或「<strong>每個音檔自動開新會議</strong>」批次整理；大於 12MB 的長音檔會自動走 Gemini Files API 通道，完成後自動清除雲端暫存。</li>
              <li>轉譯後在「會議現場」點擊任一<strong>時間標籤（如 05:33）</strong>，上方播放器會直接跳轉到該秒數重聽原音！</li>
            </ul>
          </div>
        )}

        {section === 'export' && (
          <div className="manual-body">
            <h3>1. 一鍵匯出公部門標準格式（完全離線可用）</h3>
            <ul>
              <li><strong>Word (.docx)</strong>：內建微軟正黑體正式公部門版面，含會議基本資料、重點摘要、完整框線「審查意見與辦理情形對照表」及短／中／長期追蹤表。</li>
              <li><strong>Excel (.xlsx)</strong>：三工作表試算表（對照表、摘要與待辦、逐字稿），自動調欄寬。</li>
              <li><strong>Markdown (.md)</strong>：方便貼入 Notion、HackMD 或 Email。</li>
              <li><strong>手機 ↔ 電腦轉移</strong>：至「設定與詞庫」匯出 <code>.json</code> 完整備份，傳至另一台裝置匯入即可同步文字紀錄與 43+ 筆專業術語詞庫。</li>
            </ul>

            <h3>
              <HelpCircle size={15} style={{ verticalAlign: -2, marginRight: 5 }} />
              常見問題排解
            </h3>
            <ul>
              <li><strong>無法開啟麥克風</strong>：請確認網址為 <code>https://</code> 開頭並允許麥克風權限；iPhone 請使用 Safari。</li>
              <li><strong>沒有即時字幕但秒數有跑</strong>：代表該瀏覽器不支援免費語音辨識，系統仍持續每分鐘分段錄音，結束後至「匯入音檔」點 AI 轉譯即可。</li>
              <li><strong>未看到最新功能</strong>：因 PWA 離線快取，關閉重開或重新整理頁面 1～2 次即自動更新。</li>
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
