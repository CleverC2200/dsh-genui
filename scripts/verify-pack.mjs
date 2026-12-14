#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values: options } = parseArgs({
  options: {
    keep: { type: 'boolean', default: false },
    prebuilt: { type: 'boolean', default: false },
  },
  strict: true,
})

const MAX_TARBALL = Number(process.env.GENUI_PACK_MAX_TARBALL ?? 4.5 * 1024 * 1024)
const MAX_UNPACKED = Number(process.env.GENUI_PACK_MAX_UNPACKED ?? 15 * 1024 * 1024)

const pkgJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

const exportTargets = []
for (const entry of Object.values(pkgJson.exports)) {
  if (typeof entry === 'string') exportTargets.push(entry)
  else if (entry !== null && typeof entry === 'object') {
    for (const v of Object.values(entry)) {
      if (typeof v === 'string') exportTargets.push(v)
    }
  }
}

const required = [
  'package.json', 'LICENSE', 'SKILL.md', 'README.md', 'CHANGELOG.md', 'demo-prompts.md', 'cordis.patch.yml',
  'lib/assets/mermaid.js', 'lib/assets/three.js', 'lib/assets/icons.js',
  'ICON-NAMES.md', 'THIRD_PARTY_NOTICES.md',
  'lib/assets/echarts-core.js', 'lib/assets/echarts-full.js',
  'src/index.ts', 'tsconfig.json', 'tsdown.config.ts',
  ...exportTargets,
]

const dir = mkdtempSync(join(tmpdir(), 'dsh-genui-pack-'))
let keepTarball = false
try {
  const packArgs = ['pack', '--pack-destination', dir, '--json']
  if (options.prebuilt) packArgs.push('--ignore-scripts')
  const out = execFileSync('npm', packArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const [packed] = JSON.parse(out)
  const paths = new Set(packed.files.map(f => f.path))
  const missing = required.filter(p => !paths.has(p.startsWith('./') ? p.slice(2) : p))
  if (missing.length > 0) {
    console.error(`verify-pack: FAIL — missing required entries: ${missing.join(', ')}`)
    throw new Error('pack verification failed')
  }

  const forbidden = [...paths].filter(p =>
    p.endsWith('.map')
    || p.includes('.tsbuildinfo')
    || /^lib\/types\/.*\.js$/.test(p),
  )
  if (forbidden.length > 0) {
    console.error(`verify-pack: FAIL — forbidden entries in pack:\n  ${forbidden.join('\n  ')}`)
    throw new Error('pack verification failed')
  }

  const tarballPath = resolve(dir, packed.filename)
  const tarballBytes = statSync(tarballPath).size
  const problems = []
  if (tarballBytes > MAX_TARBALL) problems.push(`tarball ${tarballBytes} > ${MAX_TARBALL}`)
  if (packed.unpackedSize > MAX_UNPACKED) problems.push(`unpacked ${packed.unpackedSize} > ${MAX_UNPACKED}`)
  if (problems.length > 0) {
    console.error(`verify-pack: FAIL — ${problems.join('; ')}`)
    throw new Error('pack verification failed')
  }

  console.log(`verify-pack: OK — ${packed.filename}`)
  console.log(`  tarball ${(tarballBytes / 1048576).toFixed(2)} MB (max ${(MAX_TARBALL / 1048576).toFixed(0)} MB), unpacked ${(packed.unpackedSize / 1048576).toFixed(2)} MB (max ${(MAX_UNPACKED / 1048576).toFixed(0)} MB), ${packed.entryCount} files`)
  if (options.keep) {
    const sha256 = createHash('sha256').update(readFileSync(tarballPath)).digest('hex')
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tarball=${tarballPath}\nsha256=${sha256}\n`)
    console.log(`  tarball path ${tarballPath}`)
    console.log(`  sha256 ${sha256}`)
    keepTarball = true
  }
} finally {
  if (!keepTarball) rmSync(dir, { recursive: true, force: true })
}
