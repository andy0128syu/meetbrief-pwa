import {
  BookOpen,
  ClipboardCheck,
  Download,
  FileAudio,
  FileText,
  HelpCircle,
  KeyRound,
  Mic,
  Users,
  X,
} from 'lucide-react'
import { useState } from 'react'
import fullManualMarkdown from '../../USER_MANUAL.md?raw'

interface UserManualModalProps {
  onClose: () => void
  onOpenInstallModal: () => void
}

type GuideSection = 'setup' | 'live' | 'reviewer' | 'speakers' | 'audio' | 'export'

export function UserManualModal({ onClose, onOpenInstallModal }: UserManualModalProps) {
  const [section, setSection] = useState<GuideSection>('setup')

  const handleDownloadGuide = () => {
    const blob = new Blob([fullManualMarkdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = '議錄助手_MeetBrief_完整操作說明書.md'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 800 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 className="card-title" style={{ fontSize: 18 }}>
              <BookOpen size={19} />
              議錄助手 MeetBrief｜完整操作說明書
            </h2>
            <p className="card-subtitle">
              純前端本地優先 PWA：所有錄音、PDF 書面資料、逐字稿與個人 AI 金鑰保存於本機裝置。使用 AI 功能時會傳送給你設定的 AI 服務；即時字幕依瀏覽器不同，聲音可能傳送至瀏覽器廠商的語音服務。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleDownloadGuide}>
              <Download size={13} />
              下載完整說明書 (.md)
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="關閉">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${section === 'setup' ? 'active' : ''}`}
            onClick={() => setSection('setup')}
          >
            <KeyRound size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            安裝＆AI金鑰
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'live' ? 'active' : ''}`}
            onClick={() => setSection('live')}
          >
            <Mic size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            團隊現場＆小抄
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'reviewer' ? 'active' : ''}`}
            onClick={() => setSection('reviewer')}
          >
            <ClipboardCheck size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            審查委員模式
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'speakers' ? 'active' : ''}`}
            onClick={() => setSection('speakers')}
          >
            <Users size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            與會名單＆人聲
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'audio' ? 'active' : ''}`}
            onClick={() => setSection('audio')}
          >
            <FileAudio size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            2GB音檔匯入
          </button>
          <button
            type="button"
            className={`filter-pill ${section === 'export' ? 'active' : ''}`}
            onClick={() => setSection('export')}
          >
            <FileText size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            匯出＆FAQ
          </button>
        </div>

        {section === 'setup' && (
          <div className="manual-body">
            <h3>1. 跨平台安裝（免 App Store／免安裝檔）</h3>
            <ul>
              <li>
                <strong>Windows / macOS / Linux</strong>：使用 Chrome 或 Edge 開啟公開網址，點擊網址列右側「安裝應用程式」圖示即可成為獨立視窗 App。
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ marginLeft: 8 }}
                  onClick={() => {
                    onClose()
                    onOpenInstallModal()
                  }}
                >
                  查看各平台安裝圖解
                </button>
              </li>
              <li><strong>iPhone / iPad (iOS)</strong>：請務必使用 <strong>Safari</strong> 開啟 → 點底部中央「分享」→ 下滑點「加入主畫面」→「新增」。</li>
              <li><strong>Android</strong>：使用 Chrome 開啟 → 右上角 <code>⋮</code> 選單 →「安裝應用程式」。</li>
            </ul>

            <h3>2. 免費申請與設定 Google Gemini API Key（2026 新版 AQ. 格式）</h3>
            <ol>
              <li>前往 Google AI Studio（<code>https://aistudio.google.com/apikey</code>），以<strong>個人 @gmail.com 帳號</strong>登入並同意服務條款。</li>
              <li>新用戶可能已自動產生一把預設金鑰；若無則點右上角 <strong>「Create API key」</strong> → 命名並選取專案 → 按「Create key」。</li>
              <li>2026 年起新金鑰為 <strong><code>AQ.</code> 開頭</strong>的 Auth Key（舊版為 <code>AIza</code>，兩者皆相容），點擊右下角 <strong>「Copy key」</strong> 複製。</li>
              <li>切至本程式 <strong>「設定與詞庫」</strong> → 貼入「Gemini API Key」欄位 → 預設模型為 <code>gemini-3.5-flash-lite</code>（也可點 <strong>「偵測可用模型」</strong> 抓取帳號最新可用模型）。</li>
              <li>按右上角 <strong>「測試連線」</strong>，左下角轉為綠燈即完成！（剛建好的 <code>AQ.</code> 金鑰若遇 401，等 1 分鐘再試即可；只要不按 Set up billing 綁卡絕不收費）。</li>
            </ol>

            <h3>3. 會議清單管理與防誤刪移除</h3>
            <ul>
              <li>左側點 <strong>「+ 開啟新會議」</strong> 建立新案；頂部標題列直接點擊即可改名。</li>
              <li>點每筆會議右側 <strong>垃圾桶圖示</strong> 會展開 <strong>「確定移除？ 取消／確認移除」</strong> 防誤刪確認列；點 <strong>「清除範例」</strong> 可一鍵移掉內建範例。</li>
            </ul>
          </div>
        )}

        {section === 'live' && (
          <div className="manual-body">
            <h3>1. 雙軌即時錄音與防斷線保護</h3>
            <ol>
              <li>點擊紅色 <strong>「開始即時錄音」</strong> 並允許麥克風權限：同步啟動免費 <code>zh-TW</code> 即時字幕（自動套用 43 筆專業詞庫糾錯）、<strong>整場錄成一個檔案（每 5 秒備份）</strong>，以及手機防休眠鎖定。</li>
              <li>會議休息可按 <strong>「暫停／繼續」</strong>，結束務必按 <strong>「結束並存檔」</strong>。</li>
              <li>若同事低聲提醒重要線索（如「第 9 頁數據已重抓」），在左欄底部速記框輸入後點 <strong>「旁白」</strong>，系統會以暖琥珀色獨立標示並納入 AI 回覆素材。</li>
              <li>看到關鍵發言可點該段右上角 <strong>「轉為提問」</strong>，或點垃圾桶移除雜訊段落。</li>
            </ol>

            <h3>2. 委員提問追蹤 ＆ 起立口頭回覆小抄</h3>
            <ol>
              <li>委員連續發表第 1～N 點意見後，點上方藍色 <strong>「AI 精修＆抓取提問」</strong>，自動修正逐字稿標點、分離旁白，並拆解每條意見、頁碼與法規年份到右側追蹤板。</li>
              <li>輪到團隊回應時，切右側篩選列至 <strong>「待回覆」</strong>，集中檢視未答題目。</li>
              <li>點擊卡片內的 <strong>「生成回覆要點」</strong>，AI 會結合「事前參考資料＋團隊旁白線索」產出禮貌且具體的口頭回覆講稿，支援直接修改與一鍵「複製」。</li>
              <li>答完一題點擊右上角 <strong>「待回覆 → 已回覆」</strong>，頂部紅字待回覆數即時歸零，保證零漏答！</li>
            </ol>
          </div>
        )}

        {section === 'reviewer' && (
          <div className="manual-body">
            <h3>1. 一鍵切換角色：專案團隊 ↔ 審查委員</h3>
            <ul>
              <li>點擊頂部標題列右側的 <strong>「專案團隊 ｜ 審查委員」</strong> 切換鈕，立即轉為委員審查介面（與團隊資料分開保存，隨時可互切不遺失）。</li>
            </ul>

            <h3>2. 會前：上傳 PDF 報告書／簡報 ＋ AI 書面預審</h3>
            <ol>
              <li>進入 <strong>「書面與意見單」</strong>（或會議現場點 <strong>「書面 PDF」</strong>），選擇文件類型（報告書／簡報／法規）並拖曳上傳 PDF（支援大型 PDF，自動透過 Gemini Files API 安全讀取並在分析後刪除暫存）。</li>
              <li>點擊 <strong>「AI 書面預審（生成初審提問）」</strong>，系統會自動檢核 <strong>數據矛盾、法規過舊、架構缺漏、執行風險／經費效益</strong>，直接附頁碼與風險等級產出初審提問清單。</li>
            </ol>

            <h3>3. 會中：聆聽現場簡報 ＋ 交叉比對抓疑點</h3>
            <ol>
              <li>切回 <strong>「會議現場」</strong> 開啟錄音收錄簡報逐字稿，點上方 <strong>「AI 比對報告＆產出提問」</strong>，自動比對口頭說法與書面 PDF 的落差。</li>
              <li>也可點逐字稿右上角 <strong>「標記疑點提問」</strong>，或在左下角輸入後點 <strong>「記疑點」</strong> 立即建立提問卡。</li>
              <li>每張提問卡提供 <strong>「現場口頭提問稿」</strong>（可按 <strong>「AI 潤飾提問稿」</strong> 與複製），狀態可依序點擊切換 <code>待提出 → 已提出 → 已獲回應</code>，並在底部記下簡報單位的現場回應。</li>
            </ol>

            <h3>4. 會後：線上編修 ＆ 匯出正式「委員審查意見單」</h3>
            <ul>
              <li>在 <strong>「書面與意見單」</strong> 可直接編輯每條正式審查意見與簡報回應，一鍵離線匯出標準 <strong>Word (.docx)</strong>、<strong>Excel (.xlsx)</strong> 與 <strong>Markdown (.md)</strong> 委員審查意見單！</li>
            </ul>
          </div>
        )}

        {section === 'speakers' && (
          <div className="manual-body">
            <h3>1. 會前設定與會人數與名單（強化 AI 人聲分辨）</h3>
            <ul>
              <li>點擊「會議現場」或「匯入音檔」中的 <strong>「與會名單」</strong>，填入<strong>本場預計出席人數</strong>（避免 AI 將同一人誤拆成多名語者）。</li>
              <li>填寫每位與會者的<strong>姓名／稱謂、角色與聲音／專長特徵</strong>（例如：<code>陳委員｜男聲、交通專家</code>、<code>林委員｜女聲、都市計畫</code>、<code>專案同事｜靠近麥克風低聲旁白</code>）。</li>
              <li>支援用逗號一次貼上多人（如 <code>王科長, 陳委員, 林委員</code>）點「批次加入」，亦可將常用團隊存成 <strong>「常用名單範本」</strong> 下次一鍵套用。</li>
            </ul>

            <h3>2. 會議現場單鍵點名（支援鍵盤數字鍵 1～9）</h3>
            <ul>
              <li>錄音列下方的 <strong>「與會發言人快選列」</strong> 會直接列出本場名單。</li>
              <li>誰拿麥克風就點一下名字（電腦版沒在輸入框打字時按鍵盤 <code>1</code>～<code>9</code> 也可秒切），即時字幕直接標上正確人名！</li>
            </ul>

            <h3>3. 會後一鍵批次更名語者</h3>
            <ul>
              <li>若 AI 轉譯時先暫標為「審查委員 A」，回放原音確認真實姓名（如「黃委員」）後，點快選列右側 <strong>「批次更名」</strong>。</li>
              <li>填入新姓名按「批次更名」，整場會議的所有<strong>逐字稿、審查意見對照表、名單與口頭回覆稱謂</strong>會一次全部同步更名！</li>
            </ul>
          </div>
        )}

        {section === 'audio' && (
          <div className="manual-body">
            <h3>1. 支援格式與批次匯入模式</h3>
            <ul>
              <li>支援全部常見格式：<code>.m4a</code>（iPhone 語音備忘錄）、<code>.mp3</code>、<code>.wav</code>、<code>.ogg</code>、<code>.webm</code>、<code>.aac</code>、<code>.flac</code>、<code>.opus</code>、<code>.mp4</code>、<code>.mov</code>、<code>.3gp</code>、<code>.amr</code>。</li>
              <li>匯入前可切換模式：<strong>「加入目前會議」</strong>（合併同場多段錄音）或 <strong>「每個音檔自動開新會議」</strong>（批次整理整個資料夾）。</li>
              <li>建議匯入前先點上方藍色提示列的 <strong>「設定與會名單／聲音特徵」</strong>，讓 AI 人聲分辨更精準！</li>
            </ul>

            <h3>2. 最高 2GB 長時數音檔 AI 轉譯 ＆ 時間點跳轉</h3>
            <ul>
              <li>點擊清單中的 <strong>「AI 轉譯＆抽取委員意見」</strong>：大於 12MB 的長音檔自動走 Gemini Files API 安全解碼（完成後自動刪除雲端暫存）；1 小時音檔約需 1～2 分鐘，請保持分頁開啟。</li>
              <li>轉譯完成後會自動產出完整逐字稿、委員審查意見、回覆小抄與待辦事項；回到「會議現場」點任一<strong>時間碼（如 05:33）</strong>，播放器即自動跳轉該秒數重聽原音！</li>
              <li>現場錄音結束後，整場會議會以單一檔案保存在此清單；舊版的每分鐘分段可一鍵合併下載，可隨時點 <strong>「下載原檔」</strong> 備份至電腦。</li>
            </ul>
          </div>
        )}

        {section === 'export' && (
          <div className="manual-body">
            <h3>1. 事前參考資料 ＆ 公部門標準對照表匯出</h3>
            <ul>
              <li><strong>事前參考資料</strong>：於「紀錄與匯出」底部貼上簡報數據／法規版本或匯入 <code>.txt/.md</code> 檔，AI 生成回覆小抄與摘要時將優先引用。</li>
              <li><strong>AI 一鍵統整 ＆ 線上編輯</strong>：自動生成高階摘要、決議與短／中／長期待辦；8 欄「審查意見與辦理情形對照表」每格皆可直接點選編輯、增刪列並自動重編項次。</li>
              <li><strong>三種離線匯出</strong>：<strong>Word (.docx)</strong>（微軟正黑體標準框線對照表）、<strong>Excel (.xlsx)</strong>（對照表／摘要待辦／逐字稿 3 工作表）、<strong>Markdown (.md)</strong>。</li>
              <li><strong>本機完整備份</strong>：至「設定與詞庫」下載 <code>.zip</code>，內含會議紀錄、錄音、PDF 與詞庫，可在另一裝置還原。檔案未加密，交付方式請依資安規定判斷。</li>
              <li><strong>原話與複查</strong>：意見與決議附原話，點時間可播放錄音；「需要複查」會列出查無依據的數字、頁碼與聽不清楚的句子。</li>
              <li><strong>修正會被記住</strong>：按鉛筆修改逐字稿後，可把正確用詞加入詞庫。</li>
              <li><strong>案件追蹤</strong>：計畫編號相同的會議會串在一起，列出未結案意見並可匯出全案對照表。</li>
              <li><strong>讓回覆引用 PDF</strong>：上傳報告書或簡報後按「擷取重點」，回覆小抄就會引用內容並標示頁碼。</li>
            </ul>

            <h3>
              <HelpCircle size={15} style={{ verticalAlign: -2, marginRight: 5 }} />
              常見問題排解（FAQ）
            </h3>
            <ul>
              <li><strong>金鑰是 <code>AQ.</code> 開頭正常嗎？</strong> 正常！此為 2026 新版 Gemini Auth Key，直接複製貼上即可；若剛建好遇 401 請等 1 分鐘再試。</li>
              <li><strong>遇到 404 模型錯誤？</strong> 本程式已預設使用 <code>gemini-3.5-flash-lite</code> 並內建 404 自動備援，也可至「設定與詞庫」點「偵測可用模型」。</li>
              <li><strong>遇到 503 或 429？</strong> 503 是 Google 伺服器忙碌，429 是用量達上限。App 會自動換模型並重試；若長音檔仍有幾段失敗，再按一次「AI 完整轉譯」只會補那幾段。</li>
              <li><strong>無免費即時字幕或未見新版功能？</strong> 無免費字幕時系統仍持續完整錄音，錄完用 AI 轉譯即可；PWA 更新請關閉重開或重整 1～2 次。</li>
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
