import { CheckCircle2, Download, Laptop, Smartphone, X } from 'lucide-react'
import { useState } from 'react'

interface InstallModalProps {
  canDirectInstall: boolean
  isInstalled: boolean
  onDirectInstall: () => Promise<boolean>
  onClose: () => void
}

export function InstallModal({
  canDirectInstall,
  isInstalled,
  onDirectInstall,
  onClose,
}: InstallModalProps) {
  const [platform, setPlatform] = useState<'ios' | 'android' | 'desktop'>('desktop')

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 className="card-title" style={{ fontSize: 18 }}>
              跨平台安裝「議錄助手 MeetBrief」到電腦與手機
            </h2>
            <p className="card-subtitle">
              本程式採用標準 PWA 架構，無需透過 App Store 或 Google Play，所有作業系統都能一鍵安裝並離線開啟。
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="關閉">
            <X size={18} />
          </button>
        </div>

        {isInstalled ? (
          <div className="notice-banner success">
            <CheckCircle2 size={17} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>你目前已透過獨立安裝模式執行「議錄助手」，可直接在桌面或主畫面隨時開啟使用！</div>
          </div>
        ) : canDirectInstall ? (
          <div
            style={{
              padding: 16,
              borderRadius: 'var(--radius-md)',
              background: 'var(--accent-soft)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ fontSize: 13.5, color: 'var(--accent-ink)', fontWeight: 600 }}>
              偵測到此裝置支援一鍵原生安裝！
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                const ok = await onDirectInstall()
                if (ok) onClose()
              }}
            >
              <Download size={16} />
              立即安裝到本裝置
            </button>
          </div>
        ) : null}

        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${platform === 'desktop' ? 'active' : ''}`}
            onClick={() => setPlatform('desktop')}
          >
            <Laptop size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            Windows / macOS / Linux
          </button>
          <button
            type="button"
            className={`filter-pill ${platform === 'ios' ? 'active' : ''}`}
            onClick={() => setPlatform('ios')}
          >
            <Smartphone size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            iPhone / iPad (iOS)
          </button>
          <button
            type="button"
            className={`filter-pill ${platform === 'android' ? 'active' : ''}`}
            onClick={() => setPlatform('android')}
          >
            <Smartphone size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
            Android 手機／平板
          </button>
        </div>

        {platform === 'desktop' && (
          <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
            <li>使用 <strong>Google Chrome</strong> 或 <strong>Microsoft Edge</strong> 開啟本程式網址。</li>
            <li>點擊瀏覽器網址列最右側的<strong>「安裝應用程式」圖示</strong>（或點右上角選單 →「儲存與分享」→「安裝頁面為應用程式」）。</li>
            <li>按下「安裝」後，桌面與應用程式清單就會出現獨立的<strong>「議錄助手」</strong>App 圖示，開會時可像原生軟體一樣獨立視窗運作。</li>
          </ol>
        )}

        {platform === 'ios' && (
          <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
            <li>請務必使用 iPhone / iPad 內建的 <strong>Safari 瀏覽器</strong>開啟本程式網址。</li>
            <li>點擊畫面底部中央的<strong>「分享」按鈕</strong>（正方形往上箭頭圖示）。</li>
            <li>往下滑動選單，點擊<strong>「加入主畫面」</strong>，再點右上角「新增」。</li>
            <li>完成後就能從主畫面全螢幕開啟「議錄助手」，支援麥克風錄音與防休眠鎖定！</li>
          </ol>
        )}

        {platform === 'android' && (
          <ol style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14 }}>
            <li>使用手機 <strong>Google Chrome</strong> 或 <strong>Edge</strong> 開啟本程式網址。</li>
            <li>點擊瀏覽器右上角 <strong>⋮ 選單</strong>，選擇<strong>「安裝應用程式」</strong>或<strong>「加到主畫面」</strong>。</li>
            <li>確認安裝後，手機桌面與應用程式抽屜即會出現「議錄助手」獨立 App，可離線查閱會議紀錄與即時錄音。</li>
          </ol>
        )}

        <div className="notice-banner info">
          <div>
            <strong>小提醒：</strong>若要分享給其他同事直接點擊網址安裝，只需將本專案的 <code>dist/</code> 靜態檔免費部署到 GitHub Pages、Cloudflare Pages、Netlify 或公司內部 HTTPS 伺服器即可（手機瀏覽器規定須為 <strong>HTTPS</strong> 網址才能啟用麥克風與 PWA 安裝）。
          </div>
        </div>
      </div>
    </div>
  )
}
