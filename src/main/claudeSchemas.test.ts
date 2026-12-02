import { describe, expect, test } from 'vitest'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { ADJUSTMENT_KEYS } from '../shared/types'
import { OUTPUT_SCHEMAS, SLIDER_GUIDE, listToAdjustments } from './claude'

// The API compiles each structured-output schema into a grammar and rejects ones that are
// too big ("The compiled grammar is too large ... Simplify your tool schemas"). Published
// limits: 24 optional parameters and 16 union-typed parameters per request; beyond that there
// is an internal size limit. In v0.2.85 the comment / Paint to edit schema had 75 properties
// (a field per slider) and was rejected. These budgets keep every schema well below that.
const MAX_PROPERTIES = 30
const MAX_PROPERTIES_PER_OBJECT = 12
const MAX_OPTIONAL = 24
const MAX_UNIONS = 16

interface Stats { properties: number; widestObject: number; optional: number; unions: number }

function measure(schema: unknown): Stats {
  const s: Stats = { properties: 0, widestObject: 0, optional: 0, unions: 0 }
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) return n.forEach(walk)
    const node = n as Record<string, unknown>
    if (node.properties && typeof node.properties === 'object') {
      const keys = Object.keys(node.properties)
      const required = new Set((node.required as string[] | undefined) ?? [])
      s.properties += keys.length
      s.widestObject = Math.max(s.widestObject, keys.length)
      s.optional += keys.filter((k) => !required.has(k)).length
    }
    if (node.anyOf || Array.isArray(node.type)) s.unions++
    Object.values(node).forEach(walk)
  }
  walk(schema)
  return s
}

describe('structured-output schemas stay small enough for the API', () => {
  for (const [name, zodSchema] of Object.entries(OUTPUT_SCHEMAS)) {
    test(name, () => {
      const stats = measure(zodOutputFormat(zodSchema as never).schema)
      expect(stats.properties, `${name}: total properties`).toBeLessThanOrEqual(MAX_PROPERTIES)
      expect(stats.widestObject, `${name}: properties in one object`).toBeLessThanOrEqual(MAX_PROPERTIES_PER_OBJECT)
      expect(stats.optional, `${name}: optional properties`).toBeLessThanOrEqual(MAX_OPTIONAL)
      expect(stats.unions, `${name}: union-typed properties`).toBeLessThanOrEqual(MAX_UNIONS)
    })
  }
})

describe('slider list', () => {
  test('turns pairs back into slider values, ignoring junk', () => {
    expect(
      listToAdjustments([
        { slider: 'exposure', value: 0.4 },
        { slider: 'satOrange', value: -10 },
        { slider: 'notASlider', value: 5 },
        { slider: 'contrast', value: Number.NaN },
        { slider: 'exposure', value: 0.6 }
      ])
    ).toEqual({ exposure: 0.6, satOrange: -10 })
    expect(listToAdjustments(undefined)).toEqual({})
  })

  test('the prompt guide names every slider', () => {
    for (const k of ADJUSTMENT_KEYS) expect(SLIDER_GUIDE).toContain(`- ${k}`)
  })
})
