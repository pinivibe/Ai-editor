import { describe, expect, it } from 'vitest'
import { masksOverlap, planLayers } from '../src/shared/layers'

describe('layer planning', () => {
  it('stacks singles only when nothing overlaps', () => {
    expect(planLayers(['a', 'b'], () => false)).toEqual([{ pinIds: ['a'] }, { pinIds: ['b'] }])
  })
  it('adds pair and triple layers for overlapping pins, above the singles', () => {
    const all = planLayers(['a', 'b', 'c'], () => true).map((l) => l.pinIds.join(''))
    expect(all).toEqual(['a', 'b', 'c', 'ab', 'ac', 'bc', 'abc'])
  })
  it('only combines pins that all overlap each other', () => {
    const ov = (x: string, y: string) => [x, y].sort().join('') !== 'ac'
    expect(planLayers(['a', 'b', 'c'], ov).map((l) => l.pinIds.join(''))).toEqual(['a', 'b', 'c', 'ab', 'bc'])
  })
  it('detects mask overlap', () => {
    expect(masksOverlap(new Float32Array([1, 1, 0, 0]), new Float32Array([0, 1, 1, 0]), 0.1)).toBe(true)
    expect(masksOverlap(new Float32Array([1, 0, 0, 0]), new Float32Array([0, 0, 1, 0]), 0.1)).toBe(false)
  })
})
