import { describe, expect, it } from 'vitest'
import { blendFalloff } from '../src/shared/blend'

describe('blendFalloff', () => {
  it('keeps a narrow selection at full strength and fades smoothly outward', () => {
    const w = 200, h = 50
    const m = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 98; x < 102; x++) m[y * w + x] = 1 // 4 px wide line
    const out = blendFalloff(m, w, h, 0.1) // 20 px fade
    const row = (x: number) => out[25 * w + x]
    expect(row(100)).toBe(1)
    expect(row(102)).toBeGreaterThan(0.95) // 1 px outside: no jump
    expect(row(112)).toBeGreaterThan(0.3)
    expect(row(112)).toBeLessThan(0.7)
    expect(row(125)).toBe(0)
    for (let x = 102; x < 125; x++) expect(row(x + 1)).toBeLessThanOrEqual(row(x))
  })
  it('keeps full strength at the image border', () => {
    const m = new Float32Array(100).fill(1)
    expect(Math.min(...blendFalloff(m, 10, 10, 0.5))).toBe(1)
  })
})
