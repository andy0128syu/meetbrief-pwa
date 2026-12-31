export type FactKind = '頁碼' | '法規年份' | '數字'

export interface Fact {
  kind: FactKind
  /** As written in the text. */
  text: string
  /** Comparable form: 十五 / 15 / 百分之十五 all become the same value. */
  value: string
}

const DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}
const SMALL: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
const BIG: Record<string, number> = { 萬: 1e4, 億: 1e8 }

export function parseNumber(raw: string): number {
  const text = raw.replace(/[,，\s]/g, '')
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const [whole, fraction] = text.split('點')
  if (/^[零〇一二兩三四五六七八九]+$/.test(whole) && whole.length > 1) {
    return Number([...whole].map((c) => DIGITS[c]).join('') + (fraction ? `.${[...fraction].map((c) => DIGITS[c] ?? '').join('')}` : ''))
  }
  let total = 0
  let section = 0
  let current: number | null = null
  for (const token of whole.match(/\d+(?:\.\d+)?|./g) ?? []) {
    if (/\d/.test(token)) current = Number(token)
    else if (token in DIGITS) current = DIGITS[token]
    else if (token in SMALL) {
      section += (current ?? 1) * SMALL[token]
      current = null
    } else if (token in BIG) {
      total += (section + (current ?? 0) || 1) * BIG[token]
      section = 0
      current = null
    }
  }
  const value = total + section + (current ?? 0)
  return fraction ? Number(`${value}.${[...fraction].map((c) => DIGITS[c] ?? '').join('')}`) : value
}

const NUM = '(?:\\d[\\d,]*(?:\\.\\d+)?[十百千]?(?:\\s*[萬億])?|[零〇一二兩三四五六七八九十百千][零〇一二兩三四五六七八九十百千萬億]*(?:點[零〇一二三四五六七八九]+)?)'
const UNIT = '(?:%|％|元|公尺|公里|公分|公頃|平方公尺|米|輛|人次|人|班|戶|處|件|場|個月|年|月|日|天|週|小時|分鐘|分|級|倍|PCU|pcu|km|m)'
const PATTERN = new RegExp(
  [
    `第\\s*(?<page>${NUM})\\s*頁`,
    `\\bP\\.?\\s*(?<p>\\d+)`,
    `(?:民國|中華民國)?\\s*(?<year>1\\d\\d|20\\d\\d|一[一二三]?[零〇一二三四五六七八九十]{1,2})\\s*年(?:度|版|\\s*\\d+\\s*月)?`,
    `百分之(?<percent>${NUM})`,
    `(?<ordinal>第\\s*${NUM}\\s*[點項條次章節階期屆個案])`,
    `(?<unit>${NUM})\\s*${UNIT}`,
    `(?<plain>\\d[\\d,]*(?:\\.\\d+)?)`,
  ].join('|'),
  'g'
)

/** Numbers, page references and years whose misreading would matter in an official reply. */
export function extractFacts(text: string): Fact[] {
  const facts: Fact[] = []
  for (const match of text.matchAll(PATTERN)) {
    const g = match.groups!
    const page = g.page ?? g.p
    const make = (kind: FactKind, raw: string) =>
      facts.push({ kind, text: match[0].trim(), value: `${kind === '數字' ? '' : kind}${parseNumber(raw)}` })
    if (page) make('頁碼', page)
    else if (g.year) make('法規年份', g.year)
    else if (g.percent) make('數字', g.percent)
    else if (g.unit) {
      // 一個人、一場 and the like are wording, not data
      if (!/^[一二兩三]$/.test(g.unit)) make('數字', g.unit)
    } else if (g.plain && g.plain.replace(/\D/g, '').length >= 2) make('數字', g.plain)
  }
  return facts
}
