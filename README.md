# 議錄助手 MeetBrief｜跨平台即時會議轉譯與委員回覆助理（PWA）

專為**台灣工程顧問、交通／城鄉規劃與公部門審查會議**打造的純前端本地優先 PWA 小程式。無需架設後端伺服器，任何電腦（Windows / macOS / Linux）與手機（iPhone / Android）開啟網址即可一鍵安裝至桌面或主畫面並離線使用。

## 核心功能

1. **🎙️ 會議現場雙軌錄音與轉譯**
   - 瀏覽器免費即時繁體中文字幕（Web Speech API，`zh-TW`），邊開會邊看字幕。
   - 可開啟「AI 即時轉譯」（需 Gemini 金鑰）：錄音時每 30～45 秒直接分析聲音，自動更新逐字稿並抓取提問。
   - 整場會議錄成單一檔案，可一鍵下載；錄音中每 5 秒備份至瀏覽器本機 IndexedDB，並啟用螢幕防休眠（Wake Lock），數小時長會議也不怕斷線遺失。
   - 內建專業術語詞庫即時校正，並支援區分「正式委員／長官意見」與「團隊內部旁白線索」。
2. **📋 即時提問追蹤板 ＆ 現場回覆小抄**
   - 自動拆解委員連續條列之第 1、2、3… 點審查意見，標註時間戳、對應頁碼／章節與引用法規年份。
   - 結合事前匯入的簡報／計畫書數據與團隊旁白線索，一鍵產生適合於審查會現場起立朗讀的口頭回覆要點。
3. **📂 全格式音檔批次匯入**
   - 支援 `.m4a`（iPhone 語音備忘錄）、`.mp3`、`.wav`、`.ogg`、`.webm`、`.aac`、`.flac`、`.opus`、`.mp4` 等常見格式。
   - 搭配個人 Google Gemini API Key，透過 Gemini Files API 單檔最高支援 **2GB** 長時數會議錄音直接轉譯與抽取委員意見。
4. **📄 公部門標準格式一鍵匯出（完全離線可用）**
   - **Word (`.docx`)**：正式會議紀錄暨「委員／長官審查意見與辦理情形對照表」。
   - **Excel (`.xlsx`)**：三工作表完整試算表（對照表、摘要與短中長期待辦、逐字稿）。
   - **Markdown (`.md`)** ＆ **本機完整備份／還原 (`.zip`)**（會議文字、錄音、PDF 與詞庫；未加密、不含金鑰）。

## 立即開啟與跨平台安裝（公開 HTTPS PWA）

- **線上網址**：https://andy0128syu.github.io/meetbrief-pwa/
- **iPhone / iPad**：以 Safari 開啟上述網址 → 點擊「分享」→「加入主畫面」。
- **Android / Windows / macOS / Linux**：以 Chrome 或 Edge 開啟上述網址 → 點擊網址列「安裝應用程式」圖示即可獨立運作。

## 自動部署（GitHub Pages）

本專案已內建 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)，每次推送至 `main` 分支都會自動建置並更新 GitHub Pages 線上版。

## 本地開發與建置

```bash
npm install
npm run dev      # 開發模式（預設 http://localhost:5173）
npm run build    # 產出含 Service Worker 與 Manifest 的靜態 PWA 至 dist/
```
