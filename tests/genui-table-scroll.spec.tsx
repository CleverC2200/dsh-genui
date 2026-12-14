import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownText } from './genui-markdown.tsx'
import { GenuiBlock } from '../src/client/GenuiBlock.tsx'
import { clearBlockState, saveBlockState } from '../src/client/interaction-store.ts'
import type { GenuiSpec } from '../src/client/spec.ts'

afterEach(cleanup)

function fenced(spec: unknown): string {
  return `\`\`\`dsh-ui\n${JSON.stringify(spec)}\n\`\`\``
}

describe('GenUI table overflow', () => {
  it('does not replay a completed entrance when the host reattaches or restores the block (issue #101)', () => {
    const stateKey = 'table-entrance-101'
    clearBlockState(stateKey)
    const spec: GenuiSpec = { items: [{ type: 'table', columns: ['A'], rows: [[103], [86], [25]] }] }
    const view = render(<GenuiBlock spec={spec} stateKey={stateKey} />)
    const reveal = view.container.querySelector<HTMLElement>('[class*="reveal"]')!
    expect(reveal.style.animation).not.toBe('none')
    fireEvent.animationEnd(view.container.querySelector('table')!)
    expect(reveal.style.animation).not.toBe('none')
    fireEvent.animationEnd(reveal)
    const parent = reveal.parentElement!
    reveal.remove()
    parent.append(reveal)
    expect(reveal.style.animation).toBe('none')
    view.unmount()
    saveBlockState(stateKey, { answers: {}, locked: false })
    const restored = render(<GenuiBlock spec={spec} stateKey={stateKey} />)
    expect(restored.container.querySelector<HTMLElement>('[class*="reveal"]')!.style.animation).toBe('none')
    restored.rerender(<GenuiBlock spec={spec} stateKey="table-entrance-new" />)
    expect(restored.container.querySelector<HTMLElement>('[class*="reveal"]')!.style.animation).not.toBe('none')
    clearBlockState(stateKey)
  })

  it('wraps the table in a scroll container (DOM structure)', () => {
    const { container } = render(<MarkdownText text={fenced({
      title: 'AS vs Subagent Tree 对比',
      items: [
        {
          type: 'table',
          columns: ['Yet Another Subagent', 'Subagent Tree'],
          rows: [
            ['把官方 subagent 升级成可配置版', '要复制源码进 monorepo + git apply 补丁（5 个文件）'],
            ['实时显示子代理的 token 和工具调用', '只有运行/完成状态'],
          ],
        },
      ],
    })} />)

    const table = container.querySelector('table')
    expect(table).not.toBeNull()
    const wrapper = table?.parentElement
    expect(wrapper).not.toBeNull()
    expect(wrapper?.tagName).toBe('DIV')
    expect(container.textContent).toContain('Subagent Tree')
  })

  it('tableWrap rule scrolls horizontally instead of clipping', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/GenuiBlock.module.css'), 'utf8')
    const match = /\.tableWrap\s*\{([^}]*)\}/.exec(css)
    expect(match, 'tableWrap rule must exist').not.toBeNull()
    const rule = match![1]!
    expect(rule).toContain('overflow-x: auto')
    expect(rule).toContain('overscroll-behavior-x: contain')
    expect(rule).not.toContain('overflow: hidden')
    expect(rule).toContain('min-width: 0')
    expect(rule).toContain('max-width: 100%')
  })

  it('does not animate table-row hover repaints (issue #55)', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/GenuiBlock.module.css'), 'utf8')
    expect(css).toMatch(/\.table tbody tr:hover\s*\{[^}]*background:/)
    const restingRule = /\.table tbody tr\s*\{([^}]*)\}/.exec(css)
    expect(restingRule?.[1] ?? '').not.toMatch(/\btransition\s*:/)
  })

  it('keeps reveal content visible when its entrance animation is deferred (issue #442)', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/GenuiBlock.module.css'), 'utf8')
    const rule = /\.reveal\s*\{([^}]*)\}/.exec(css)
    expect(rule, 'reveal rule must exist').not.toBeNull()
    expect(rule![1]).not.toMatch(/\bbackwards\b/)
    const frames = /@keyframes genuiReveal\s*\{([\s\S]*?)\n\}/.exec(css)
    expect(frames, 'genuiReveal keyframes must exist').not.toBeNull()
    expect(frames![1]).toMatch(/transform:\s*translateY\(/)
    expect(frames![1]).not.toMatch(/opacity\s*:/)
  })

  it('no animation pins a transform past its end', () => {
    const css = readFileSync(join(process.cwd(), 'src/client/GenuiBlock.module.css'), 'utf8')
    const animations = [...css.matchAll(/animation:\s*([^;]+);/g)].map(m => m[1]!)
    expect(animations.length).toBeGreaterThan(0)
    for (const value of animations) {
      expect(value, `animation "${value}" must not pin its end state`).not.toMatch(/\b(both|forwards)\b/)
    }
  })
})
