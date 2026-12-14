const SVG_INJECTION = /<script|[\s"']on[a-z]+\s*=|javascript:/i

export function assertSafeSvg(svg: string): void {
  if (SVG_INJECTION.test(svg)) {
    throw new Error('mermaid output failed the sanitization check; refusing to render')
  }
}

function diagramBody(source: string): string {
  const frontmatter = /^\s*---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m.exec(source)
  const rest = frontmatter?.index === 0 ? source.slice(frontmatter[0].length) : source
  return rest.replace(/^(?:\s|%%\{[\s\S]*?\}%%|%%[^\n]*)*/, '')
}

export function mermaidKind(source: string): string {
  return /^[A-Za-z][A-Za-z0-9-]*/.exec(diagramBody(source))?.[0] ?? ''
}

export function repairMermaidSource(code: string): string {
  const body = diagramBody(code)
  if (!/^(?:graph|flowchart(?:-v2|-elk)?)\b/.test(body)) return code
  const prelude = code.slice(0, code.length - body.length)
  const cleaned = body.replace(/`/g, '').replace(/<br\s*\/?>/gi, ' ')
  const EDGE = /(--|==|-\.)(?!>)[ \t]*([^-\n]|-(?!--))*?[ \t]*(-->|==>|\.->)/g
  const spans: string[] = []
  const masked = cleaned.replace(EDGE, (span) => {
    if (/^[-=.<>]+$/.test(span)) return span
    spans.push(span)
    return `\uE000${spans.length - 1}\uE001`
  })
  const PIPE_LINK = /(?:<|[ox])?(?:-{2,}[>ox]?|={2,}[>ox]?|-\.+-[>ox]?)[ \t]*\|/y
  const pipeSpans: string[] = []
  const closers: string[] = []
  let inQuote = false
  let copied = 0
  let maskedPipes = ''
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i]!
    if (inQuote) {
      if (ch === '\\') i++
      else if (ch === '"') inQuote = false
      continue
    }
    if (ch === '"') { inQuote = true; continue }
    if (ch === '%' && masked[i + 1] === '%') {
      const end = masked.indexOf('\n', i)
      if (end === -1) break
      i = end
      continue
    }
    if ('[({'.includes(ch)) { closers.push(ch === '[' ? ']' : ch === '(' ? ')' : '}'); continue }
    if (ch === closers[closers.length - 1]) { closers.pop(); continue }
    if (closers.length > 0 || !'<ox-='.includes(ch)) continue
    if (i > 0 && '-=.'.includes(masked[i - 1]!)) continue
    PIPE_LINK.lastIndex = i
    const link = PIPE_LINK.exec(masked)
    if (link === null) continue
    const start = PIPE_LINK.lastIndex
    let end = start
    let labelQuote = false
    for (; end < masked.length && masked[end] !== '\n'; end++) {
      if (masked[end] === '\\' && labelQuote) { end++; continue }
      if (masked[end] === '"') labelQuote = !labelQuote
      if (masked[end] === '|' && !labelQuote) break
    }
    if (masked[end] !== '|') continue
    const text = masked.slice(start, end)
    const trimmed = text.trim()
    const label = /[@\[\]]/.test(trimmed) && !trimmed.includes('"') ? `"${trimmed}"` : text
    pipeSpans.push(`${link[0]}${label}|`)
    maskedPipes += masked.slice(copied, i) + `\uE002${pipeSpans.length - 1}\uE003`
    copied = end + 1
    i = end
  }
  maskedPipes += masked.slice(copied)
  const quoted = maskedPipes.replace(
    /"(?:\\.|[^"\\\n])*"|%%[^\n]*|(\b[A-Za-z0-9_-]+)\[([^[\]"\n]+)\]|([[(])([^()[\]{}"'\n]*)([\])])/g,
    (whole, id?: string, square?: string, open?: string, bare?: string, close?: string) => {
      if (square !== undefined) {
        const label = square.trim()
        if (/^\(.*\)$|^[/\\].*[/\\]$/.test(label)) return whole
        return /[():/\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(label) ? `${id}["${label}"]` : whole
      }
      if (bare !== undefined && /[\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(bare.trim())) {
        return `${open}"${bare.trim()}"${close}`
      }
      return whole
    },
  )
  return prelude + quoted
    .replace(/\uE002(\d+)\uE003/g, (whole, i: string) => pipeSpans[Number(i)] ?? whole)
    .replace(/\uE000(\d+)\uE001/g, (whole, i: string) => spans[Number(i)] ?? whole)
}

export function prepareSankeySource(source: string): { code: string; restoreLabels?: (svg: SVGSVGElement) => void } {
  const body = diagramBody(source)
  const start = source.length - body.length
  const tokenPattern = /MSNK\d+X/g
  const reserved = new Set(source.match(tokenPattern))
  const tokens = new Map<string, string>()
  const labels = new Map<string, string>()
  let next = 0
  const encoded = body.replace(/[^\x00-\x7f]+/gu, text => {
    const existing = tokens.get(text)
    if (existing !== undefined) return existing
    let token
    do { token = `MSNK${next++}X` } while (reserved.has(token))
    tokens.set(text, token)
    labels.set(token, text)
    return token
  })
  if (labels.size === 0) return { code: source }
  return {
    code: source.slice(0, start) + encoded,
    restoreLabels(svg) {
      for (const node of svg.querySelectorAll('.node-labels text')) {
        node.textContent = node.textContent?.replace(tokenPattern, token => labels.get(token) ?? token) ?? ''
      }
    },
  }
}

const FLOWCHART_EDGE = /-->(?!>)|==>|-\.->/

export function ensureFlowchartKind(code: string): string {
  const trimmed = code.trim()
  const body = diagramBody(trimmed)
  if (/^(?:graph|flowchart)\b/.test(body) || !FLOWCHART_EDGE.test(body)) return code
  return trimmed.slice(0, trimmed.length - body.length) + `graph TD\n${body}`
}
