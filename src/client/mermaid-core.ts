import { assertSafeSvg, ensureFlowchartKind, mermaidKind, prepareSankeySource, repairMermaidSource } from './mermaid-safe.ts'
import { readMermaidThemeColor } from './mermaid-colors.ts'

let mermaidPromise: Promise<typeof import('mermaid')> | null = null

let renderSeq = 0

async function loadMermaid(target?: HTMLElement): Promise<typeof import('mermaid')> {
  mermaidPromise ??= import('mermaid')
  const m = await mermaidPromise
  const api = m.default
  const source = target ?? document.body
  const colors = new Map<string, string>()
  const token = (name: string, fallback: string): string => {
    const cached = colors.get(name)
    if (cached !== undefined) return cached
    const color = readMermaidThemeColor(name, fallback, target)
    colors.set(name, color)
    return color
  }
  api.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    themeVariables: {
      background: 'transparent',
      fontFamily: source.ownerDocument.defaultView!.getComputedStyle(source).fontFamily,
      fontSize: '13px',
      primaryColor: token('--dsw-alias-bg-layer-2', '#2c2c2e'),
      primaryTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      primaryBorderColor: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      secondaryColor: token('--dsw-alias-bg-layer-2', '#2c2c2e'),
      secondaryTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      secondaryBorderColor: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      tertiaryColor: token('--dsw-alias-bg-layer-2', '#2c2c2e'),
      tertiaryTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      tertiaryBorderColor: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      mainBkg: token('--dsw-alias-bg-layer-2', '#2c2c2e'),
      nodeBorder: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      nodeTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      lineColor: token('--dsw-alias-label-tertiary', '#8a8a92'),
      textColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      edgeLabelBackground: 'transparent',
      noteBkgColor: token('--dsw-alias-bg-layer-2', '#2c2c2e'),
      noteTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      noteBorderColor: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      actorTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      signalTextColor: token('--dsw-alias-label-primary', '#e6e6e6'),
      clusterBkg: 'transparent',
      clusterBorder: token('--dsw-alias-border-l2', 'rgba(255,255,255,0.12)'),
      titleColor: token('--dsw-alias-label-primary', '#e6e6e6'),
    },
    themeCSS: [
      '.node rect, .node polygon, .node circle, .node ellipse { rx: 8px; ry: 8px; stroke-width: 1px; }',
      '.cluster rect { rx: 10px; ry: 10px; }',
      '.edgePath .path { stroke-width: 1.4px; }',
      '.label { color: inherit; }',
    ].join(' '),
    suppressErrorRendering: true,
  })
  return m
}

const ALLOWED_KINDS = [
  'flowchart', 'flowchart-v2', 'flowchart-elk', 'graph',
  'sequenceDiagram', 'classDiagram', 'classDiagram-v2',
  'stateDiagram', 'stateDiagram-v2',
  'gantt', 'pie', 'erDiagram', 'journey', 'gitGraph',
  'mindmap', 'timeline', 'quadrantChart', 'requirementDiagram',
  'sankey', 'sankey-beta', 'xychart', 'xychart-beta', 'block', 'block-beta', 'architecture-beta',
  'kanban', 'packet', 'packet-beta', 'radar-beta', 'treemap', 'treemap-beta',
  'C4Context', 'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment',
]

async function renderInto(m: typeof import('mermaid'), id: string, code: string, container: HTMLDivElement,
  restoreLabels?: (svg: SVGSVGElement) => void): Promise<string> {
  container.style.position = 'fixed'
  container.style.left = '-100000px'
  container.style.top = '0'
  container.style.margin = '0'
  document.body?.appendChild(container)
  try {
    const { svg } = await m.default.render(id, code, container)
    assertSafeSvg(svg)
    if (restoreLabels === undefined) return svg

    container.innerHTML = svg
    const diagram = container.querySelector('svg')!
    restoreLabels(diagram)
    const { x, y, width, height } = diagram.getBBox()
    diagram.setAttribute('viewBox', `${x} ${y} ${width} ${height}`)
    if (diagram.style.maxWidth) diagram.style.maxWidth = `${width}px`
    if (diagram.getAttribute('width') !== '100%') {
      diagram.setAttribute('width', String(width))
      diagram.setAttribute('height', String(height))
    }
    const restored = diagram.outerHTML
    assertSafeSvg(restored)
    return restored
  } finally {
    container.remove()
  }
}

export async function renderMermaid(code: string, target?: HTMLElement): Promise<string> {
  let trimmed = code.trim()
  let kind = mermaidKind(trimmed)
  if (!ALLOWED_KINDS.includes(kind)) {
    const lenient = ensureFlowchartKind(trimmed)
    if (lenient !== trimmed) {
      trimmed = lenient
      kind = 'graph'
    }
  }
  if (!ALLOWED_KINDS.includes(kind)) {
    throw new Error(`mermaid kind '${kind}' is not allowed`)
  }
  const sankey = /^sankey(-beta)?$/i.test(kind) ? prepareSankeySource(trimmed) : null
  const renderCode = sankey !== null ? sankey.code : trimmed
  const m = await loadMermaid(target)
  const container = document.createElement('div')
  const host = target?.ownerDocument
  if (host !== undefined && host !== document) {
    const typography = host.defaultView!.getComputedStyle(host.body)
    document.body.style.fontFamily = typography.fontFamily
    document.body.style.fontSize = typography.fontSize
    document.body.style.fontWeight = typography.fontWeight
    document.body.style.lineHeight = typography.lineHeight
  }
  try {
    try {
      return await renderInto(m, `genui-mermaid-${renderSeq++}`, renderCode, container, sankey?.restoreLabels)
    } catch (error) {
      const repaired = repairMermaidSource(renderCode)
      if (repaired !== renderCode) {
        return await renderInto(m, `genui-mermaid-${renderSeq++}`, repaired, container, sankey?.restoreLabels)
      }
      throw error
    }
  } finally {
    container.remove()
  }
}
