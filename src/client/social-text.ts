import type {} from './social-text-dependencies.js'
import extractUrlsWithIndices from 'twitter-text/dist/extractUrlsWithIndices.js'
import twitterTextConfigs from 'twitter-text/dist/configs.js'
import parseTweet from 'twitter-text/dist/parseTweet.js'

export const X_POST_LIMIT = twitterTextConfigs.defaults.maxWeightedTweetLength
export const X_URL_WEIGHT = twitterTextConfigs.defaults.transformedURLLength
export const LINKEDIN_POST_LIMIT = 3000


export function normalizeXText(text: string): string {
  return text.normalize('NFC')
}

export interface XUrlMatch { start: number; end: number; url: string }

export function findXUrls(text: string): XUrlMatch[] {
  return extractUrlsWithIndices(normalizeXText(text)).map(({ url, indices: [start, end] }) => ({ start, end, url }))
}

export function xDisplayUrl(url: string): string {
  const shown = url.replace(/^https?:\/\/(www\.)?/iu, '')
  return shown.length > 30 ? `${shown.slice(0, 29)}…` : shown
}

export interface XCharStatus {
  weightedLength: number
  limit: number
  remaining: number
  valid: boolean
  empty: boolean
  permillage: number
  level: 'ok' | 'near' | 'over' | 'invalid'
}

export function xCharStatus(text: string, limit: number = X_POST_LIMIT): XCharStatus {
  const options = limit === X_POST_LIMIT ? twitterTextConfigs.defaults : { ...twitterTextConfigs.defaults, maxWeightedTweetLength: limit }
  const { weightedLength, valid, permillage } = parseTweet(text, options)
  const remaining = limit - weightedLength
  const empty = text.length === 0
  const level = remaining < 0 ? 'over' : !valid && !empty ? 'invalid' : remaining <= 20 ? 'near' : 'ok'
  return { weightedLength, limit, remaining, valid, empty, permillage, level }
}

export function countXChars(text: string): number {
  return xCharStatus(text).weightedLength
}


export const LINKEDIN_FOLD = {
  desktop: { chars: 210, lines: 3, charsPerLine: 70 },
  mobile: { chars: 140, lines: 3, charsPerLine: 47 },
} as const

export type LinkedInDevice = keyof typeof LINKEDIN_FOLD

export interface LinkedInFold {
  visible: string
  truncated: boolean
  visibleChars: number
  totalChars: number
  cutBy: 'chars' | 'lines' | null
}

export function countLinkedInChars(text: string): number {
  let count = 0
  for (const _ of text) count += 1
  return count
}

function snapToWordBoundary(chars: string[], cut: number): number {
  if (cut >= chars.length || /\s/u.test(chars[cut] ?? '') || /\s/u.test(chars[cut - 1] ?? '')) return cut
  for (let i = cut - 1; i > 0; i--) if (/\s/u.test(chars[i]!)) return i
  return cut
}

export function linkedInFold(text: string, device: LinkedInDevice = 'desktop'): LinkedInFold {
  const budget = LINKEDIN_FOLD[device]
  const chars = Array.from(text.replace(/\r\n?/gu, '\n'))
  const totalChars = chars.length
  let linesLeft = budget.lines
  let index = 0
  let lineCut: number | undefined
  while (index < chars.length) {
    let end = chars.indexOf('\n', index)
    if (end === -1) end = chars.length
    const length = end - index
    const rendered = Math.max(1, Math.ceil(length / budget.charsPerLine))
    if (rendered > linesLeft) {
      lineCut = index + linesLeft * budget.charsPerLine
      break
    }
    linesLeft -= rendered
    index = end + 1
    if (linesLeft === 0) {
      if (index < chars.length) lineCut = end
      break
    }
  }
  const charCut = totalChars > budget.chars ? budget.chars : undefined
  const rawCut = Math.min(lineCut ?? Infinity, charCut ?? Infinity)
  const restIsBlank = (from: number) => chars.slice(from).every(char => /\s/u.test(char))
  if (rawCut === Infinity || restIsBlank(rawCut)) {
    return { visible: chars.join(''), truncated: false, visibleChars: totalChars, totalChars, cutBy: null }
  }
  const cutBy = lineCut !== undefined && lineCut < (charCut ?? Infinity) ? 'lines' : 'chars'
  const snapped = snapToWordBoundary(chars, rawCut)
  const visible = chars.slice(0, snapped).join('').replace(/\s+$/u, '')
  return { visible, truncated: true, visibleChars: countLinkedInChars(visible), totalChars, cutBy }
}
