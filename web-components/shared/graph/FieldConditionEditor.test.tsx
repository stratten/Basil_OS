// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import FieldConditionEditor from './FieldConditionEditor'
import { normalizeCondition, type ConditionKind, type FilterCondition } from './attributeFilterConditions'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
/** What the owner holds, which is what a Filters dialog does: a finished rule, or nothing. */
let held: FilterCondition | undefined
let handedOver: FilterCondition[] = []
let clear: () => void = () => {}

function Harness({ kind }: { kind: ConditionKind }) {
  const [condition, setCondition] = useState<FilterCondition | undefined>(undefined)
  clear = () => setCondition(undefined)
  held = condition
  return (
    <FieldConditionEditor
      label="Field"
      kind={kind}
      condition={condition}
      onChange={(next) => {
        handedOver.push(next)
        setCondition(normalizeCondition(next) ?? undefined)
      }}
    />
  )
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function input(label: string): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
}

async function commit(label: string, value: string) {
  const box = input(label)
  await act(async () => setInput(box, value))
  await act(async () => {
    box.focus()
    box.blur()
  })
}

async function chooseOp(label: string) {
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Field comparison"]')!.click())
  const option = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((node) => node.textContent === label)!
  await act(async () => option.click())
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  held = undefined
  handedOver = []
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('FieldConditionEditor', () => {
  it('starts a number on "is" and applies the value when the box loses focus, not while typing', async () => {
    await act(async () => root.render(<Harness kind="number" />))
    await act(async () => setInput(input('Field value'), '4'))
    expect(handedOver).toHaveLength(0)
    await commit('Field value', '4')
    expect(held).toEqual({ kind: 'number', op: 'eq', value: '4' })
  })

  it('asks for both ends of a range and puts them the right way round', async () => {
    await act(async () => root.render(<Harness kind="number" />))
    await chooseOp('is between')
    await commit('Field from', '9')
    // One end alone is not a rule yet.
    expect(held).toBeUndefined()
    expect(input('Field from').value).toBe('9')
    await commit('Field to', '2')
    expect(held).toEqual({ kind: 'number', op: 'between', value: '2', value2: '9' })
  })

  it('asks for a number of days for a relative date', async () => {
    await act(async () => root.render(<Harness kind="date" />))
    await chooseOp('is older than')
    expect(input('Field number of days').type).toBe('number')
    expect(container.textContent).toContain('days')
    await commit('Field number of days', '60')
    expect(held).toEqual({ kind: 'date', op: 'older_than_days', value: '60' })
  })

  it('applies a picked date at once', async () => {
    await act(async () => root.render(<Harness kind="date" />))
    const box = input('Field value')
    expect(box.type).toBe('date')
    await act(async () => setInput(box, '2026-02-03'))
    expect(held).toEqual({ kind: 'date', op: 'eq', value: '2026-02-03' })
  })

  it('does not apply a value that is not a number', async () => {
    await act(async () => root.render(<Harness kind="number" />))
    await commit('Field value', 'abc')
    expect(held).toBeUndefined()
  })

  it('empties its boxes when the owner clears the rule, such as by removing the chip', async () => {
    await act(async () => root.render(<Harness kind="text" />))
    await chooseOp('contains')
    await commit('Field value', 'ann')
    expect(held).toEqual({ kind: 'text', op: 'contains', value: 'ann' })
    await act(async () => clear())
    expect(input('Field value').value).toBe('')
  })
})
