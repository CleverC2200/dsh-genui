import { assetUrl } from '../asset-loader.ts'
import { bytesToBase64 } from './base64.ts'
import { parseGenuiArtifact } from './parse.ts'
import { collectGenuiMediaRefs, inlineStandaloneMedia, isDesktopMediaUrl } from './media.ts'
import { analyzeGenuiPortability } from './portability.ts'
import { GenuiExportError, type GenuiArtifactV1, type GenuiStandaloneAsset } from './types.ts'
import { STANDALONE_THEME_CSS } from './standalone-theme.ts'
import type { GenuiSpec } from '../spec.ts'

const bundleCache = new Map<string, Promise<Uint8Array>>()

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function cachedBundle(name: string, code: GenuiStandaloneAsset | 'runtime'): Promise<Uint8Array> {
  const existing = bundleCache.get(name)
  if (existing !== undefined) return existing
  const task = fetch(assetUrl(name)).then(async response => {
    if (!response.ok) throw new GenuiExportError(code === 'runtime' ? 'runtime-fetch-failed' : 'asset-fetch-failed', `${name}: HTTP ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }).catch(error => {
    bundleCache.delete(name)
    if (error instanceof GenuiExportError) throw error
    throw new GenuiExportError(code === 'runtime' ? 'runtime-fetch-failed' : 'asset-fetch-failed', `${name}: ${error instanceof Error ? error.message : 'fetch failed'}`)
  })
  bundleCache.set(name, task)
  return task
}

function bundleElement(name: string, bytes: Uint8Array): string {
  return `<script type="application/octet-stream" data-genui-bundle="${name}">${bytesToBase64(bytes)}</script>`
}

export function resolveMediaUrls(spec: GenuiSpec, baseURI: string): GenuiSpec {
  const copy = structuredClone(spec)
  for (const ref of collectGenuiMediaRefs(copy)) {
    const media = ref.src
    if (media === '' || /^https?:\/\//i.test(media)) continue
    const url = new URL(media, baseURI)
    if (isDesktopMediaUrl(url) && isDesktopMediaUrl(new URL(baseURI))) continue
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new GenuiExportError('artifact-invalid', `media URL cannot be exported: ${media}`)
    ref.set(url.href)
  }
  return copy
}

function bootstrapSource(): string {
  return `
async function loadBundle(element) {
  const binary = atob(element.textContent.trim());
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }));
  try {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function start() {
  for (const element of document.querySelectorAll('[data-genui-bundle]:not([data-genui-bundle=mermaid])')) await loadBundle(element);
  const encoded = document.querySelector('#genui-artifact').textContent.trim();
  const artifact = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), character => character.charCodeAt(0))));
  window.__GenuiStandalone__.mount(document.querySelector('#genui-root'), artifact);
}
start().catch(error => {
  const root = document.querySelector('#genui-root');
  root.textContent = error instanceof Error ? error.message : 'GenUI could not start';
  root.setAttribute('role', 'alert');
});
`
}

function mediaPayload(media: ReadonlyMap<string, string> | undefined): string {
  if (media === undefined || media.size === 0) return ''
  const json = JSON.stringify(Object.fromEntries(media)).replace(/</g, '\\u003c')
  return `<script type="application/json" id="genui-media">${json}</script>`
}

export function createStandaloneHtmlDocument(
  artifact: GenuiArtifactV1,
  bundles: ReadonlyMap<string, Uint8Array>,
  baseURI = document.baseURI,
  media?: ReadonlyMap<string, string>,
): string {
  const htmlArtifact = { ...artifact, spec: resolveMediaUrls(artifact.spec, baseURI) }
  const encodedArtifact = bytesToBase64(new TextEncoder().encode(JSON.stringify(htmlArtifact)))
  const portability = analyzeGenuiPortability(artifact.spec)
  const engines = portability.requiredAssets.map(name => {
    const bytes = bundles.get(`${name}.js`)
    if (bytes === undefined) throw new GenuiExportError('asset-fetch-failed', `${name}.js: bundle unavailable`)
    return bundleElement(name, bytes)
  }).join('\n')
  const runtime = bundles.get('standalone-runtime.js')
  if (runtime === undefined) throw new GenuiExportError('runtime-fetch-failed', 'standalone-runtime.js: bundle unavailable')
  const csp = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; font-src data:; img-src 'self' data: blob: https: http:; media-src 'self' data: blob: https: http:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    + (portability.hasVisual ? '; frame-src about:' : '')
  return `<!doctype html>
<html lang="${artifact.presentation.locale === 'zh' ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(artifact.spec.title ?? 'GenUI')}</title>
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <style>${STANDALONE_THEME_CSS}</style>
</head>
<body${artifact.presentation.theme === 'dark' ? ' data-ds-dark-theme' : ''}>
  <main id="genui-root"></main>
  <script type="application/octet-stream" id="genui-artifact">${encodedArtifact}</script>
  ${mediaPayload(media)}
  ${engines}
  ${bundleElement('runtime', runtime)}
  <script>${bootstrapSource()}</script>
</body>
</html>`
}

export async function buildStandaloneHtml(rawArtifact: GenuiArtifactV1): Promise<string> {
  const artifact = parseGenuiArtifact(rawArtifact)
  if (artifact === null) throw new GenuiExportError('artifact-invalid', 'invalid GenUI artifact')
  const report = analyzeGenuiPortability(artifact.spec)
  if (report.customTypes.length > 0) {
    throw new GenuiExportError('unsupported-custom-component', `custom components: ${report.customTypes.join(', ')}`)
  }
  const baseURI = typeof document === 'undefined' ? 'about:blank' : document.baseURI
  const spec = baseURI === 'about:blank' ? artifact.spec : resolveMediaUrls(artifact.spec, baseURI)
  const media = baseURI === 'about:blank' ? undefined : await inlineStandaloneMedia(spec, baseURI)
  const names = [...report.requiredAssets.map(name => `${name}.js`), 'standalone-runtime.js']
  const results = await Promise.all(names.map(async name => [name, await cachedBundle(name, name === 'standalone-runtime.js' ? 'runtime' : name.slice(0, -3) as GenuiStandaloneAsset)] as const))
  return createStandaloneHtmlDocument({ ...artifact, spec }, new Map(results), baseURI, media)
}
