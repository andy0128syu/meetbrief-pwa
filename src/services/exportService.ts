import type { AudioSegmentRecord, GlossaryTerm, Meeting } from '../types/meeting'
import type { CaseItem } from '../utils/cases'
import { formatLocalDate, formatTimecode } from '../utils/format'

export function downloadBlob(blob: Blob, filename: string, keepMs = 1000): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), keepMs)
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || '會議紀錄'
}

/**
 * Neutralizes spreadsheet formula injection (cells starting with =, +, -, @, tab, CR)
 * while keeping empty placeholders readable.
 */
export function sanitizeSpreadsheetText(value: string | undefined | null, emptyFallback = '—'): string {
  const text = (value ?? '').trim()
  if (!text) return emptyFallback
  if (text === '-') return emptyFallback
  if (/^[=+\-@\t\r]/.test(text)) return `'${text}`
  return text
}

export function downloadRecording(meeting: Meeting, segment: AudioSegmentRecord): void {
  const name =
    segment.source === 'imported-file'
      ? segment.fileName
      : `${sanitizeFileName(meeting.title)}_${meeting.dateStr}_${segment.fileName}`
  downloadBlob(segment.blob, name)
}

function statusLabel(status: string): string {
  if (status === 'answered') return '已回覆'
  if (status === 'followup') return '會後補件'
  return '待回覆'
}

export function exportMeetingToMarkdown(meeting: Meeting): void {
  const lines: string[] = []
  lines.push(`# ${meeting.title}`)
  lines.push('')
  lines.push(`- **計畫編號／標的**：${meeting.projectCode || '未填寫'}`)
  lines.push(`- **會議類型**：${meeting.meetingType}`)
  lines.push(`- **日期**：${meeting.dateStr}`)
  lines.push(`- **地點**：${meeting.location || '未填寫'}`)
  lines.push(`- **會議總時長**：${formatTimecode(meeting.durationSec)}`)
  lines.push('')

  if (meeting.summary.executiveSummary) {
    lines.push('## 一、會議重點摘要')
    lines.push('')
    lines.push(meeting.summary.executiveSummary)
    lines.push('')
  }

  if (meeting.summary.keyDecisions.length) {
    lines.push('## 二、重要決議事項')
    lines.push('')
    meeting.summary.keyDecisions.forEach((d, idx) => {
      lines.push(`${idx + 1}. ${d}`)
    })
    lines.push('')
  }

  if (meeting.summary.policyHighlights.length) {
    lines.push('## 三、政策方向與法令協調重點')
    lines.push('')
    meeting.summary.policyHighlights.forEach((p) => {
      lines.push(`- ${p}`)
    })
    lines.push('')
  }

  lines.push('## 四、審查意見與辦理情形對照表')
  lines.push('')
  lines.push('| 項次 | 委員／單位 | 分類 | 對應頁碼／法規 | 審查意見摘要 | 辦理情形／回覆說明 | 修正頁次 | 狀態 |')
  lines.push('| :---: | :--- | :--- | :--- | :--- | :--- | :--- | :---: |')
  for (const q of meeting.questions) {
    const refStr = [q.pageRef, q.regulationRef].filter(Boolean).join('；') || '-'
    const esc = (s: string) => (s || '-').replace(/\|/g, '｜').replace(/\n/g, '<br/>')
    lines.push(
      `| ${q.orderNo} | ${esc(q.speaker)} | ${esc(q.category)} | ${esc(refStr)} | ${esc(q.questionText)} | ${esc(q.formalResponse || q.spokenReplyDraft)} | ${esc(q.revisedPage)} | ${statusLabel(q.status)} |`
    )
  }
  lines.push('')

  if (meeting.summary.actionItems.length) {
    lines.push('## 五、短中長期待辦事項（Action Items）')
    lines.push('')
    lines.push('| 期程分類 | 待辦工作事項 | 負責單位 | 預計完成時間 | 完成狀態 |')
    lines.push('| :---: | :--- | :--- | :--- | :---: |')
    for (const a of meeting.summary.actionItems) {
      lines.push(`| ${a.horizon} | ${a.task} | ${a.owner || '-'} | ${a.dueDate || '-'} | ${a.done ? '已完成' : '辦理中'} |`)
    }
    lines.push('')
  }

  if (meeting.transcript.length) {
    lines.push('## 附錄：會議逐字稿紀錄')
    lines.push('')
    for (const t of meeting.transcript) {
      lines.push(`- **[${formatTimecode(t.timestampSec)}] ${t.speaker}（${t.role}）**：${t.text}`)
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_${meeting.dateStr}.md`)
}

export async function exportMeetingToExcel(meeting: Meeting): Promise<void> {
  const XLSX = await import('xlsx')
  const wb = XLSX.utils.book_new()
  const cell = (v: string | undefined) => sanitizeSpreadsheetText(v)

  // Sheet 1: 審查意見與辦理情形對照表
  const qRows = meeting.questions.map((q) => ({
    項次: q.orderNo,
    '委員／單位': cell(q.speaker),
    時間點: formatTimecode(q.timestampSec),
    意見分類: q.category,
    '對應頁碼／章節': cell(q.pageRef),
    '引用法規／版本': cell(q.regulationRef),
    審查意見摘要: cell(q.questionText),
    團隊旁白線索: cell(q.teamHint),
    現場口頭回覆要點: cell(q.spokenReplyDraft),
    '辦理情形／書面回覆說明': cell(q.formalResponse),
    修正頁次: cell(q.revisedPage),
    負責組別: cell(q.owner),
    狀態: statusLabel(q.status),
  }))

  const wsQuestions = XLSX.utils.json_to_sheet(
    qRows.length
      ? qRows
      : [{ 項次: 1, '委員／單位': '（尚無資料）', 審查意見摘要: '', '辦理情形／書面回覆說明': '' }]
  )
  wsQuestions['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 10 },
    { wch: 12 },
    { wch: 18 },
    { wch: 24 },
    { wch: 42 },
    { wch: 24 },
    { wch: 42 },
    { wch: 42 },
    { wch: 14 },
    { wch: 14 },
    { wch: 10 },
  ]
  XLSX.utils.book_append_sheet(wb, wsQuestions, '審查意見回覆對照表')

  // Sheet 2: 會議摘要與待辦清單
  const summaryAoA: Array<Array<string>> = [
    ['會議名稱', cell(meeting.title)],
    ['計畫編號／標的', cell(meeting.projectCode)],
    ['會議類型', meeting.meetingType],
    ['日期', meeting.dateStr],
    ['地點', cell(meeting.location)],
    ['會議重點摘要', cell(meeting.summary.executiveSummary)],
    [],
    ['重要決議事項'],
    ...meeting.summary.keyDecisions.map((d, i) => [`${i + 1}`, cell(d)]),
    [],
    ['期程分類', '待辦工作事項', '負責單位', '預計完成時間', '狀態'],
    ...meeting.summary.actionItems.map((a) => [
      a.horizon,
      cell(a.task),
      cell(a.owner),
      cell(a.dueDate),
      a.done ? '已完成' : '辦理中',
    ]),
  ]
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoA)
  wsSummary['!cols'] = [{ wch: 18 }, { wch: 52 }, { wch: 16 }, { wch: 16 }, { wch: 12 }]
  XLSX.utils.book_append_sheet(wb, wsSummary, '會議摘要與待辦')

  // Sheet 3: 會議逐字稿
  const trRows = meeting.transcript.map((t, idx) => ({
    序號: idx + 1,
    時間戳: formatTimecode(t.timestampSec),
    發言人: cell(t.speaker),
    角色分類: t.role,
    逐字內容: cell(t.text),
  }))
  const wsTranscript = XLSX.utils.json_to_sheet(
    trRows.length ? trRows : [{ 序號: 1, 時間戳: '00:00', 發言人: '—', 角色分類: '—', 逐字內容: '（尚無逐字稿）' }]
  )
  wsTranscript['!cols'] = [{ wch: 6 }, { wch: 10 }, { wch: 14 }, { wch: 12 }, { wch: 70 }]
  XLSX.utils.book_append_sheet(wb, wsTranscript, '會議逐字稿')

  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_審查意見對照表_${meeting.dateStr}.xlsx`)
}

/** One table over all reviews of a case, for the final report to the agency. */
export async function exportCaseToExcel(projectCode: string, meetings: Meeting[], items: CaseItem[]): Promise<void> {
  const XLSX = await import('xlsx')
  const cell = (v: string | undefined) => sanitizeSpreadsheetText(v)
  const titles = new Map(meetings.map((m) => [m.id, m.dateStr]))
  const rows = items.map((i) => ({
    會議日期: i.dateStr,
    會議名稱: cell(i.meetingTitle),
    項次: i.orderNo,
    '委員／單位': cell(i.speaker),
    審查意見: cell(i.opinion),
    辦理情形: cell(i.response),
    修正頁次: cell(i.revisedPage),
    '後續審查情形（AI 比對，待確認）': cell(
      i.followUps.map((f) => `${titles.get(f.meetingId) ?? ''} ${f.result}${f.note ? `：${f.note}` : ''}`).join('\n')
    ),
    是否結案: i.closed ? '已結案' : '未結案',
  }))
  const sheet = XLSX.utils.json_to_sheet(rows)
  sheet['!cols'] = [12, 28, 6, 14, 46, 46, 14, 46, 10].map((wch) => ({ wch }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, '全案辦理情形')
  const blob = new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  downloadBlob(blob, `${sanitizeFileName(projectCode)}_全案辦理情形對照表_${formatLocalDate()}.xlsx`)
}

const FONT_FAMILY = 'Microsoft JhengHei'

export interface WordExportOptions {
  landscape?: boolean
}

export async function exportMeetingToWord(meeting: Meeting, options: WordExportOptions = {}): Promise<void> {
  const docx = await import('docx')
  const {
    AlignmentType,
    BorderStyle,
    Document,
    Footer,
    HeadingLevel,
    Packer,
    PageNumber,
    PageOrientation,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = docx

  /** Splits newline-separated text into proper Word paragraphs so multi-line cells render cleanly. */
  const cellParagraphs = (
    text: string,
    bold = false,
    align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT
  ) => {
    const lines = (text || '—').split(/\r?\n/)
    return lines.map(
      (line, idx) =>
        new Paragraph({
          alignment: align,
          spacing: {
            before: idx === 0 ? 60 : 20,
            after: idx === lines.length - 1 ? 60 : 20,
            line: 280,
          },
          children: [
            new TextRun({
              text: line || ' ',
              bold,
              size: 20, // 10pt
              font: FONT_FAMILY,
            }),
          ],
        })
    )
  }

  const TABLE_BORDERS = {
    top: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    left: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    right: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'D8DCE3' },
    insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'D8DCE3' },
  }

  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = []

  // Document Title
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 140 },
      children: [
        new TextRun({
          text: `${meeting.title}`,
          bold: true,
          size: 32,
          color: '1B4D7A',
          font: FONT_FAMILY,
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [
        new TextRun({
          text: '會議紀錄暨審查意見辦理情形對照表',
          size: 24,
          color: '4A5568',
          font: FONT_FAMILY,
        }),
      ],
    })
  )

  // Metadata Table
  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: TABLE_BORDERS,
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 18, type: WidthType.PERCENTAGE },
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('計畫編號／標的', true),
            }),
            new TableCell({
              width: { size: 32, type: WidthType.PERCENTAGE },
              children: cellParagraphs(meeting.projectCode || '—'),
            }),
            new TableCell({
              width: { size: 18, type: WidthType.PERCENTAGE },
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('會議日期', true),
            }),
            new TableCell({
              width: { size: 32, type: WidthType.PERCENTAGE },
              children: cellParagraphs(meeting.dateStr),
            }),
          ],
        }),
        new TableRow({
          children: [
            new TableCell({
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('會議類型', true),
            }),
            new TableCell({ children: cellParagraphs(meeting.meetingType) }),
            new TableCell({
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('會議地點', true),
            }),
            new TableCell({ children: cellParagraphs(meeting.location || '—') }),
          ],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 200 }, children: [] })
  )

  // Executive Summary
  if (meeting.summary.executiveSummary) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 160, after: 100 },
        children: [
          new TextRun({ text: '一、會議重點摘要', bold: true, size: 24, color: '1B4D7A', font: FONT_FAMILY }),
        ],
      }),
      ...meeting.summary.executiveSummary.split(/\r?\n/).map(
        (line) =>
          new Paragraph({
            spacing: { after: 120, line: 320 },
            children: [new TextRun({ text: line, size: 21, font: FONT_FAMILY })],
          })
      )
    )
  }

  // Key Decisions
  if (meeting.summary.keyDecisions.length) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 140, after: 100 },
        children: [
          new TextRun({ text: '二、重要決議事項', bold: true, size: 24, color: '1B4D7A', font: FONT_FAMILY }),
        ],
      })
    )
    meeting.summary.keyDecisions.forEach((d, i) => {
      children.push(
        new Paragraph({
          spacing: { after: 80, line: 300 },
          children: [new TextRun({ text: `${i + 1}. ${d}`, size: 21, font: FONT_FAMILY })],
        })
      )
    })
  }

  // Committee Questions & Response Table
  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 200, after: 120 },
      children: [
        new TextRun({
          text: '三、委員／長官審查意見與辦理情形對照表',
          bold: true,
          size: 24,
          color: '1B4D7A',
          font: FONT_FAMILY,
        }),
      ],
    })
  )

  const headerCells = [
    { label: '項次', width: 7 },
    { label: '委員／單位', width: 13 },
    { label: '頁碼／法規', width: 16 },
    { label: '審查意見摘要', width: 28 },
    { label: '辦理情形／回覆說明', width: 26 },
    { label: '修正頁次', width: 10 },
  ]

  const tableRows: Array<InstanceType<typeof TableRow>> = [
    new TableRow({
      tableHeader: true,
      children: headerCells.map(
        (h) =>
          new TableCell({
            width: { size: h.width, type: WidthType.PERCENTAGE },
            shading: { fill: '1B4D7A', type: ShadingType.CLEAR },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 80, after: 80 },
                children: [
                  new TextRun({ text: h.label, bold: true, size: 20, color: 'FFFFFF', font: FONT_FAMILY }),
                ],
              }),
            ],
          })
      ),
    }),
  ]

  for (const q of meeting.questions) {
    const refCombined = [q.pageRef, q.regulationRef].filter(Boolean).join('\n') || '—'
    tableRows.push(
      new TableRow({
        children: [
          new TableCell({ children: cellParagraphs(String(q.orderNo), true, AlignmentType.CENTER) }),
          new TableCell({ children: cellParagraphs(`${q.speaker}\n[${q.category}]`) }),
          new TableCell({ children: cellParagraphs(refCombined) }),
          new TableCell({ children: cellParagraphs(q.questionText) }),
          new TableCell({ children: cellParagraphs(q.formalResponse || q.spokenReplyDraft || '辦理中') }),
          new TableCell({ children: cellParagraphs(q.revisedPage || '—', false, AlignmentType.CENTER) }),
        ],
      })
    )
  }

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: TABLE_BORDERS,
      rows: tableRows,
    })
  )

  // Action Items
  if (meeting.summary.actionItems.length) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 220, after: 120 },
        children: [
          new TextRun({ text: '四、短中長期追蹤待辦事項', bold: true, size: 24, color: '1B4D7A', font: FONT_FAMILY }),
        ],
      }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: TABLE_BORDERS,
        rows: [
          new TableRow({
            tableHeader: true,
            children: ['期程', '工作事項', '負責單位', '預計完成'].map(
              (title) =>
                new TableCell({
                  shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
                  children: cellParagraphs(title, true, AlignmentType.CENTER),
                })
            ),
          }),
          ...meeting.summary.actionItems.map(
            (a) =>
              new TableRow({
                children: [
                  new TableCell({ children: cellParagraphs(a.horizon, true, AlignmentType.CENTER) }),
                  new TableCell({ children: cellParagraphs(a.task) }),
                  new TableCell({ children: cellParagraphs(a.owner || '—', false, AlignmentType.CENTER) }),
                  new TableCell({ children: cellParagraphs(a.dueDate || '—', false, AlignmentType.CENTER) }),
                ],
              })
          ),
        ],
      })
    )
  }

  const landscape = options.landscape ?? true
  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
            },
            margin: { top: 900, right: 900, bottom: 900, left: 900 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: `${meeting.title}　第 `, size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ text: ' 頁／共 ', size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ text: ' 頁', size: 18, color: '718096', font: FONT_FAMILY }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  })

  const blob = await Packer.toBlob(doc)
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_會議紀錄暨對照表_${meeting.dateStr}.docx`)
}

export function exportFullBackupJson(meetings: Meeting[], glossary: GlossaryTerm[]): void {
  const payload = {
    app: 'MeetBrief',
    version: 1,
    exportedAt: new Date().toISOString(),
    meetings,
    glossary,
  }
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  })
  const dateStr = formatLocalDate()
  downloadBlob(blob, `議錄助手MeetBrief_本地備份_${dateStr}.json`)
}

function reviewerStatusLabel(status: string): string {
  if (status === 'resolved') return '已獲回應'
  if (status === 'asked') return '已提出'
  return '待提出'
}

export function exportReviewerOpinionsToMarkdown(meeting: Meeting): void {
  const inquiries = meeting.reviewerInquiries || []
  const lines: string[] = []
  lines.push(`# ${meeting.title} — 委員審查意見單`)
  lines.push('')
  lines.push(`- **計畫編號／標的**：${meeting.projectCode || '未填寫'}`)
  lines.push(`- **審查類型**：${meeting.meetingType}`)
  lines.push(`- **審查日期**：${meeting.dateStr}`)
  lines.push(`- **地點**：${meeting.location || '未填寫'}`)
  lines.push('')
  lines.push('## 委員審查意見與簡報單位現場回應')
  lines.push('')
  lines.push('| 項次 | 分類／風險 | 對應頁碼／章節 | 書面／口頭依據 | 委員正式審查意見 | 簡報單位現場回應紀錄 | 狀態 |')
  lines.push('| :---: | :---: | :--- | :--- | :--- | :--- | :---: |')

  for (const item of inquiries) {
    const esc = (s: string) => (s || '-').replace(/\|/g, '｜').replace(/\n/g, '<br/>')
    lines.push(
      `| ${item.orderNo} | ${item.category}（${item.severity}） | ${esc(item.pageRef)} | ${esc(item.evidenceGap)} | ${esc(item.formalComment || item.questionDraft)} | ${esc(item.presenterReply)} | ${reviewerStatusLabel(item.status)} |`
    )
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_委員審查意見單_${meeting.dateStr}.md`)
}

export async function exportReviewerOpinionsToExcel(meeting: Meeting): Promise<void> {
  const XLSX = await import('xlsx')
  const cell = (v: string | undefined) => sanitizeSpreadsheetText(v)
  const wb = XLSX.utils.book_new()
  const inquiries = meeting.reviewerInquiries || []

  const rows = inquiries.map((item) => ({
    項次: item.orderNo,
    意見分類: item.category,
    風險等級: item.severity,
    來源: item.source === 'pre-review' ? '會前書面預審' : item.source === 'live-cross-check' ? '現場交叉比對' : '手動記疑點',
    '對應頁碼／章節': cell(item.pageRef),
    '書面／口頭依據與疑點': cell(item.evidenceGap),
    現場口頭提問稿: cell(item.questionDraft),
    委員正式審查意見: cell(item.formalComment),
    簡報單位現場回應紀錄: cell(item.presenterReply),
    狀態: reviewerStatusLabel(item.status),
  }))

  const ws = XLSX.utils.json_to_sheet(
    rows.length ? rows : [{ 項次: 1, 意見分類: '一般疑問', 委員正式審查意見: '（尚無資料）' }]
  )
  ws['!cols'] = [
    { wch: 6 },
    { wch: 12 },
    { wch: 10 },
    { wch: 14 },
    { wch: 20 },
    { wch: 36 },
    { wch: 42 },
    { wch: 42 },
    { wch: 36 },
    { wch: 10 },
  ]
  XLSX.utils.book_append_sheet(wb, ws, '委員審查意見單')

  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_委員審查意見單_${meeting.dateStr}.xlsx`)
}

export async function exportReviewerOpinionsToWord(
  meeting: Meeting,
  options: WordExportOptions = {}
): Promise<void> {
  const docx = await import('docx')
  const {
    AlignmentType,
    BorderStyle,
    Document,
    Footer,
    Packer,
    PageNumber,
    PageOrientation,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = docx

  const cellParagraphs = (
    text: string,
    bold = false,
    align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT
  ) => {
    const lines = (text || '—').split(/\r?\n/)
    return lines.map(
      (line, idx) =>
        new Paragraph({
          alignment: align,
          spacing: {
            before: idx === 0 ? 60 : 20,
            after: idx === lines.length - 1 ? 60 : 20,
            line: 280,
          },
          children: [
            new TextRun({
              text: line || ' ',
              bold,
              size: 20,
              font: FONT_FAMILY,
            }),
          ],
        })
    )
  }

  const TABLE_BORDERS = {
    top: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    left: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    right: { style: BorderStyle.SINGLE, size: 4, color: 'C8CDD5' },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 4, color: 'D8DCE3' },
    insideVertical: { style: BorderStyle.SINGLE, size: 4, color: 'D8DCE3' },
  }

  const inquiries = meeting.reviewerInquiries || []
  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = []

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 140 },
      children: [
        new TextRun({
          text: `${meeting.title}`,
          bold: true,
          size: 32,
          color: '1B4D7A',
          font: FONT_FAMILY,
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 240 },
      children: [
        new TextRun({
          text: '審查委員審查意見單',
          size: 24,
          color: '4A5568',
          font: FONT_FAMILY,
        }),
      ],
    })
  )

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: TABLE_BORDERS,
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 18, type: WidthType.PERCENTAGE },
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('計畫編號／標的', true),
            }),
            new TableCell({
              width: { size: 32, type: WidthType.PERCENTAGE },
              children: cellParagraphs(meeting.projectCode || '—'),
            }),
            new TableCell({
              width: { size: 18, type: WidthType.PERCENTAGE },
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('審查日期', true),
            }),
            new TableCell({
              width: { size: 32, type: WidthType.PERCENTAGE },
              children: cellParagraphs(meeting.dateStr),
            }),
          ],
        }),
        new TableRow({
          children: [
            new TableCell({
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('會議類型', true),
            }),
            new TableCell({ children: cellParagraphs(meeting.meetingType) }),
            new TableCell({
              shading: { fill: 'EDF2F7', type: ShadingType.CLEAR },
              children: cellParagraphs('會議地點', true),
            }),
            new TableCell({ children: cellParagraphs(meeting.location || '—') }),
          ],
        }),
      ],
    }),
    new Paragraph({ spacing: { after: 220 }, children: [] })
  )

  const headers = [
    { label: '項次', width: 7 },
    { label: '分類／風險', width: 13 },
    { label: '頁碼／章節', width: 15 },
    { label: '委員正式審查意見', width: 37 },
    { label: '簡報單位現場回應紀錄', width: 28 },
  ]

  const rows: Array<InstanceType<typeof TableRow>> = [
    new TableRow({
      tableHeader: true,
      children: headers.map(
        (h) =>
          new TableCell({
            width: { size: h.width, type: WidthType.PERCENTAGE },
            shading: { fill: '1B4D7A', type: ShadingType.CLEAR },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 80, after: 80 },
                children: [
                  new TextRun({ text: h.label, bold: true, size: 20, color: 'FFFFFF', font: FONT_FAMILY }),
                ],
              }),
            ],
          })
      ),
    }),
  ]

  for (const item of inquiries) {
    const commentText = item.formalComment || item.questionDraft || '—'
    const fullComment = item.evidenceGap ? `${commentText}\n（依據：${item.evidenceGap}）` : commentText
    rows.push(
      new TableRow({
        children: [
          new TableCell({ children: cellParagraphs(String(item.orderNo), true, AlignmentType.CENTER) }),
          new TableCell({ children: cellParagraphs(`${item.category}\n風險：${item.severity}`, false, AlignmentType.CENTER) }),
          new TableCell({ children: cellParagraphs(item.pageRef || '—') }),
          new TableCell({ children: cellParagraphs(fullComment) }),
          new TableCell({ children: cellParagraphs(item.presenterReply || '（待紀錄）') }),
        ],
      })
    )
  }

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: TABLE_BORDERS,
      rows,
    })
  )

  const landscape = options.landscape ?? true
  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
            },
            margin: { top: 900, right: 900, bottom: 900, left: 900 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: `${meeting.title}　委員審查意見單　第 `, size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ text: ' 頁／共 ', size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18, color: '718096', font: FONT_FAMILY }),
                  new TextRun({ text: ' 頁', size: 18, color: '718096', font: FONT_FAMILY }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  })
  const blob = await Packer.toBlob(doc)
  downloadBlob(blob, `${sanitizeFileName(meeting.title)}_委員審查意見單_${meeting.dateStr}.docx`)
}
