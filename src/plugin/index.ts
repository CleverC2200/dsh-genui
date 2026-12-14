import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type { SkillProvider } from '@deepseek-ai/dsh-skill'
import type SkillRegistry from '@deepseek-ai/dsh-skill'
import type ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { fromMarkdown } from 'mdast-util-from-markdown'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type WorkingDirectoryService = {
  ensure(agent: Agent, signal?: AbortSignal): Promise<string>
}
import { createRenderUiTool, createValidateDshUiTool } from './tool.ts'
import { installFenceFeedback } from './fence-feedback.ts'
import { installDshGoNative } from './dsh-go-native.ts'
import { COMPONENT_SCHEMAS } from '../client/genui-runtime/schema.ts'



const ASSET_ROUTE_PATH = '/plugins/@changfenhuang/dsh-genui/assets'

const ASSET_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.js$/

export function assetEtag(body: Uint8Array): string {
  return `"${createHash('sha1').update(body).digest('hex').slice(0, 20)}"`
}

export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header
  if (raw === undefined) return false
  return raw.split(',').some((candidate) => {
    const value = candidate.trim().replace(/^W\//, '')
    return value === '*' || value === etag
  })
}

export async function serveGenuiAsset(
  req: IncomingMessage,
  res: ServerResponse,
  assetDirectory?: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    res.end()
    return
  }
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
  } catch {
    res.writeHead(400)
    res.end()
    return
  }
  const rel = pathname.startsWith(`${ASSET_ROUTE_PATH}/`) ? pathname.slice(ASSET_ROUTE_PATH.length) : null
  if (rel === null) {
    res.writeHead(404)
    res.end()
    return
  }
  const file = rel.slice(1)
  if (!ASSET_FILE_RE.test(file)) {
    res.writeHead(404)
    res.end()
    return
  }
  try {
    const dir = assetDirectory ?? fileURLToPath(new URL('./assets/', import.meta.url))
    const body = await readFile(join(dir, file))
    const etag = assetEtag(body)
    const versioned = new URL(req.url ?? '/', 'http://x').searchParams.has('rev')
    const headers = {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
      etag,
    }
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.writeHead(304, headers)
      res.end()
      return
    }
    res.writeHead(200, headers)
    res.end(body)
  } catch {
    res.writeHead(404)
    res.end()
  }
}

const RENDER_UI_TOOL_GUIDANCE = '- Tool channel: render_ui 用于工具结果区域的独立 UI；正文内联用围栏，持续更新的会话面板用 panel:true。围栏和工具都能交互并保存状态，按呈现位置选择。'
const COMPONENT_REFERENCE_PLACEHOLDER = 'dsh-genui:component-reference'
const LOAD_GENUI_SKILL = 'Before emitting UI, MUST call the skill tool to load `genui`.'

export const GENUI_SECTION_TEXT = `Reply UI in \`dsh-ui\` JSON:

\`\`\`dsh-ui
{"items":[{"type":"callout","content":"一个 items 对象一个组件"},{"type":"table","columns":["组件","字段"],"rows":[["callout","content"]]}]}
\`\`\`

${LOAD_GENUI_SKILL}
RFC2119: MUST=必须；SHOULD=推荐；MAY=可选。

fenceSection: full。SHOULD 优先直接用最小的合适组件，不必等用户提醒：
- 比较选项或取舍 → table / choices；视觉前后差异 → compare。
- 趋势、占比、多指标关系 → chart / echart / table；单个数字用正文。
- 日程、排班 → schedule。任务进度、里程碑 → gantt。
- 步骤、分支或结构关系 → steps / diagram / mermaid。
- 筛选、选择、简单计算 → input / select / choices + computed。
- 联动筛选、透视、逐行试算、自定版式 → visual（本地 HTML / SVG / JS）。校验输入，按筛选范围汇总。
普通解释和短清单默认正文。按内容选择，不按篇幅或数量触发。信息只呈现一次。MUST 服从用户明确的纯文字要求。card MAY 用作容器。
生成围栏本身不是仓库视觉改动，无需读源码、写文件或起服务。开发排错时按需操作。

Rules:
- LANGUAGE: MUST match reply+UI to conversation language; NEVER infer it from examples/tools. Replace \`<user-language ...>\`; never emit placeholders literally.
- JSON MUST 严格合法：≥3 节点或含 table 时 MUST 调 validate_dsh_ui，按诊断修改并重验；通过后 MUST 逐字复制 native_fence_json / validated_json / repaired_json，不重新编写。小围栏字段存疑也先验证。
- warning=block_markdown：按 replacement 改写并重验。
- 规模: ≤200 节点、嵌套≤8 层（超出被截断）。组件节点必须带字符串 \`type\`，字段遵循 genui skill。
- LOCAL-FIRST + actions: UI 能自己完成的状态变化在本地处理；action 用于需要模型参与的操作。交互以 [genui-action] name + 组件数据回传。
- Secrets ban: 不索取密码、API Key、Token、恢复码；需要时拒绝并解释。
${RENDER_UI_TOOL_GUIDANCE}
- \`dsh-ui\` 只写在**回答正文**。思考块里验证 spec，正文输出同一份。
- Panel: "panel":true 只渲染进会话面板 dock 并原地更新；"append":true 追加，上限 200 节点/200 次，满了发 replace。面板来的 [genui-action] 只回一个 panel:true 围栏 + 至多一行 10 字内确认。`

export const GENUI_MINIMAL_SECTION_TEXT = `fenceSection: minimal. RFC2119: MUST=required; MAY=optional.
MAY emit reply-body \`dsh-ui\` JSON; MUST follow user preference.
${LOAD_GENUI_SKILL}
生成围栏无需改文件或启动应用。

\`\`\`dsh-ui
{"items":[{"type":"text","content":"Example"}]}
\`\`\``

const GENUI_QUICK_REFERENCE = [
  '## 组件词汇（只允许这些 type）',
  Object.keys(COMPONENT_SCHEMAS).map(type => `\`${type}\``).join(' · '),
  '- chart: kind (bars/line/donut), data [{label,value}]; table: columns + rows; callout: content, tone (info/success/warning/error).',
  '- visual: html (self-contained HTML with inline CSS, SVG or JavaScript), optional title.',
  '- stat: label + value; keyvalue: pairs [{key,value}]; steps: steps [{title}]; file-tree: items [{name,type}] (file/dir).',
  '- schedule / gantt: axis {start,end} (optional on gantt; HH:mm, or YYYY-MM-DD / YYYY-MM-DD HH:mm on gantt), rows [{label,start,end,progress?,milestone?}] or [{group,items,axis?}].',
  '- button/choices 需要 action 才能回传。需要结构或字段诊断时，调用 validate_dsh_ui（若可用）。',
].join('\n')

const GENUI_REFERENCE_RULES = 'Reply and write UI text in the conversation language. Never request passwords, API keys, tokens, or recovery codes. Validate complex specs with validate_dsh_ui and fix diagnostics. For panels, panel:true replaces the panel; append:true appends, within 200 nodes and 200 appends. Respond to panel actions with an updated panel.'

export const name = '@changfenhuang/dsh-genui'
export const inject = ['systemPrompt']

const BUNDLED_SKILL_RANK = 600
const BUNDLED_SKILL_PROVIDER = 'dsh-genui'
const BUNDLED_SKILL_INVOCATION = { modelInvocable: true, userInvocable: true } as const

function frontmatterField(front: string, key: string): string | undefined {
  const line = new RegExp('^\\s*' + key + '\\s*:\\s*(.+?)\\s*$', 'mu').exec(front)
  return line?.[1]?.replace(/^['"]|['"]$/gu, '')
}

function bundledSkillPath(): string {
  const moduleDirectory = dirname(fileURLToPath(new URL(import.meta.url)))
  return basename(moduleDirectory) === 'plugin'
    ? resolve(moduleDirectory, '../../SKILL.md')
    : resolve(moduleDirectory, '../SKILL.md')
}

function componentReference(raw: string, loadedSkill?: string): string {
  const nodes = fromMarkdown(raw).children
  const headings = ['组件词汇（只允许这些 type）', '行内富文本（文字类回答的底座）', 'Computed（输入驱动计算）', '地图 ']
  return headings.map(title => {
    const index = nodes.findIndex(node => node.type === 'heading' && node.children[0]?.type === 'text' && node.children[0].value === title)
    if (index < 0) throw new Error(`genui SKILL.md 缺少组件参考章节：${title}`)
    const heading = nodes[index]!
    if (heading.type !== 'heading' || heading.position?.start.offset === undefined) throw new Error(`genui SKILL.md 章节位置无效：${title}`)
    const remaining = nodes.slice(index + 1)
    const nextIndex = remaining.findIndex(node => node.type === 'heading' && node.depth <= heading.depth)
    const section = nextIndex < 0 ? remaining : remaining.slice(0, nextIndex)
    const selected = section.filter(node => node.type !== 'code').flatMap(node => node.type === 'list' ? node.children : [node])
    const source = (node: typeof heading | (typeof selected)[number]) => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start === undefined || end === undefined) throw new Error(`genui SKILL.md 章节内容位置无效：${title}`)
      return raw.slice(start, end)
    }
    const missing = selected.map(source).filter(part => loadedSkill === undefined || !loadedSkill.includes(part))
    return missing.length === 0 ? '' : [source(heading), ...missing].join('\n\n')
  }).filter(Boolean).join('\n\n')
}

function isSkillLoader(tool: ToolDefinition | undefined): boolean {
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
  const input = tool?.parameters?.properties
  const output = tool?.output?.schema
  return record(input) && record(input.name) && input.name.type === 'string'
    && record(output) && record(output.properties) && record(output.properties.content)
    && output.properties.content.type === 'string'
}

function bundledSkillProvider(): SkillProvider {
  const path = bundledSkillPath()
  const raw = readFileSync(path, 'utf8')
  const end = raw.indexOf('\n---\n', 4)
  if (!raw.startsWith('---\n') || end < 0) throw new Error('genui SKILL.md has invalid frontmatter')
  const description = frontmatterField(raw.slice(4, end), 'description')
  if (description === undefined) throw new Error('genui SKILL.md frontmatter has no description')
  return {
    name: BUNDLED_SKILL_PROVIDER,
    list: () => Promise.resolve([{
      name: 'genui',
      description,
      invocation: BUNDLED_SKILL_INVOCATION,
      source: 'bundled',
      provider: BUNDLED_SKILL_PROVIDER,
      path,
      resourceBase: { kind: 'directory', path: dirname(path) },
      rank: BUNDLED_SKILL_RANK,
      locator: path,
    }]),
    get: () => Promise.resolve({
      name: 'genui',
      description,
      invocation: BUNDLED_SKILL_INVOCATION,
      source: 'bundled',
      provider: BUNDLED_SKILL_PROVIDER,
      path,
      resourceBase: { kind: 'directory', path: dirname(path) },
      content: raw.slice(end + 5),
    }),
  }
}

export interface GenuiPluginConfig {
  fenceFeedback?: boolean

  renderUiTool?: boolean

  fenceSection?: 'full' | 'minimal' | false
}

export function apply(ctx: Context, config?: GenuiPluginConfig): void {
  const owner = ctx.get('genuiActivation', false) as Context['fiber'] | undefined
  if (owner) {
    ctx.on('internal/status', fiber => {
      if (fiber === owner && !fiber.store && ctx.fiber.uid !== null) {
        void ctx.fiber.restart().catch(error => ctx.logger.error(error))
      }
    })
    return
  }
  ctx.provide('genuiActivation', ctx.fiber)
  installDshGoNative(ctx, config?.fenceSection !== false)
  const renderUiToolEnabled = config?.renderUiTool !== false
  const fenceText = config?.fenceSection === 'minimal' ? GENUI_MINIMAL_SECTION_TEXT : GENUI_SECTION_TEXT
  const ownFenceText = renderUiToolEnabled ? fenceText : fenceText.replace(`${RENDER_UI_TOOL_GUIDANCE}\n`, '')
  let bundledRaw: string | undefined
  ctx.systemPrompt.section({
    name: 'genui:reference',
    order: ctx.systemPrompt.getSectionOrder('STRUCTURED_OUTPUT'),
    interpolate: false,
    text: () => COMPONENT_REFERENCE_PLACEHOLDER,
  })
  if (config?.fenceSection !== false) {
    ctx.systemPrompt.section({
      name: 'genui:fence',
      order: ctx.systemPrompt.getSectionOrder('STRUCTURED_OUTPUT'),
      text: () => ownFenceText,
    })
  }
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const skills = ctx.reflect.get('skills') as SkillRegistry | undefined
    const tools = ctx.reflect.get('tools') as (Pick<ToolRuntime, 'get'> & {
      getAll?: (scope?: typeof context.scope) => readonly ToolDefinition[]
      schemas?: (scope?: typeof context.scope) => readonly ToolDefinition[]
    }) | undefined
    const scopedTool = tools?.get('skill', context.scope)
    const sdkSection = assembly.sections.find(section => section.name === 'tools:sdk')
    const schemas = tools?.getAll?.(context.scope) ?? tools?.schemas?.(context.scope) ?? []
    const skillSchemaVisible = schemas.some(tool => tool.name === 'skill')
    const toolVisible = isSkillLoader(scopedTool) && skillSchemaVisible && (sdkSection === undefined || sdkSection.text.includes('skill'))
    let skillAvailable = false
    let referenceUpdate = ''
    if (skills && toolVisible) {
      const agent = context.scope as Agent | undefined
      const workingDirectory = ctx.reflect.get('workingDirectory') as WorkingDirectoryService | undefined
      const cwd = agent?.session && workingDirectory ? await workingDirectory.ensure(agent, context.signal) : undefined
      const lookup = { scope: context.scope, signal: context.signal, cwd }
      const summary = (await skills.list(lookup)).find(skill => skill.name === 'genui')
      if (summary?.invocation.modelInvocable) {
        const skill = await skills.get('genui', lookup)
        if (skill?.invocation.modelInvocable) {
          skillAvailable = true
          referenceUpdate = componentReference(bundledRaw ??= readFileSync(bundledSkillPath(), 'utf8'), skill.content)
        }
      }
    }
    const referenceEnabled = config?.fenceSection !== false
      || (renderUiToolEnabled && schemas.some(tool => tool.name === 'render_ui'))
    const referenceText = !referenceEnabled ? '' : skillAvailable ? referenceUpdate : GENUI_QUICK_REFERENCE
    return {
      ...assembly,
      sections: assembly.sections.map(section => {
        if (section.name === 'genui:reference' && section.text === COMPONENT_REFERENCE_PLACEHOLDER) return { ...section, text: referenceText }
        if (section.name === 'genui:fence' && section.text === ownFenceText && (!skillAvailable || referenceUpdate)) {
          const guidance = skillAvailable
            ? `${LOAD_GENUI_SKILL} For behavior, fields and delivery, current system guidance and reference updates MUST take precedence over the loaded skill.`
            : 'Follow the GenUI reference in this system prompt.'
          const text = section.text.replace(LOAD_GENUI_SKILL, guidance)
          return { ...section, text: config?.fenceSection === 'minimal' ? `${text}\n\n${GENUI_REFERENCE_RULES}` : text }
        }
        return section
      }),
    }
  })
  installFenceFeedback(ctx, config?.fenceFeedback !== false, renderUiToolEnabled)
  ctx.inject(['tools'], (toolsCtx) => {
    toolsCtx.effect(function* () {
      if (renderUiToolEnabled) {
        yield toolsCtx.tools.register(createRenderUiTool())
      }
      yield toolsCtx.tools.register(createValidateDshUiTool(config?.fenceSection !== false))
    }, 'dsh-genui: model tools')
  })

  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.skills.registerProvider(() => bundledSkillProvider())
  })

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.reflect.get('webServer') as { register(route: unknown): () => void }
    webCtx.effect(
      () => webServer.register({ kind: 'prefix', path: ASSET_ROUTE_PATH, handler: (req: IncomingMessage, res: ServerResponse) => serveGenuiAsset(req, res) }),
      'dsh-genui: asset route',
    )
  })
}
