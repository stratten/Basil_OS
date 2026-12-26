// @vitest-environment node

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const tokenizedSelect = readFileSync(fileURLToPath(new URL('./tokenized-select.css', import.meta.url)), 'utf8')
const followup = readFileSync(fileURLToPath(new URL('../text/rich-text-followup.css', import.meta.url)), 'utf8')
const optionRow = readFileSync(fileURLToPath(new URL('./option-row.css', import.meta.url)), 'utf8')

function rule(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`)
  expect(start, `missing rule ${selector}`).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}

describe('dropdown selected-row contract', () => {
  it('defines the selected and hover look once, as outline-only tokens', () => {
    expect(optionRow).toContain('--option-selected-background: transparent;')
    expect(optionRow).toContain('--option-selected-outline: inset 0 0 0 var(--border-thin, 1px) var(--primary);')
    expect(optionRow).toContain('--option-selected-color: var(--text-primary);')
    expect(optionRow).toContain('--option-hover-background:')
  })

  it('makes the TokenizedSelect selected row read the tokens, with no solid fill', () => {
    const selected = rule(tokenizedSelect, '.tokenized-select__option.is-selected')
    expect(selected).toContain('var(--option-selected-background)')
    expect(selected).toContain('var(--option-selected-outline)')
    expect(selected).toContain('var(--option-selected-color)')
    expect(selected).not.toMatch(/background:\s*var\(--primary\)/)
    expect(tokenizedSelect).toContain("@import './option-row.css';")
  })

  it('makes the model selector selected row (used by the Agent Task Dropdown) read the same tokens', () => {
    const selected = followup.split('\n').find((line) => line.startsWith('.model-selector-option.selected {'))
    expect(selected).toBeDefined()
    expect(selected).toContain('var(--option-selected-background)')
    expect(selected).toContain('var(--option-selected-outline)')
    expect(selected).not.toContain('color-mix(in srgb, var(--secondary)')
    expect(followup).toContain("@import '../inputs/option-row.css';")
  })
})
