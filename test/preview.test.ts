import { describe, expect, it } from 'vitest'
import { adjustPixel, renderPreview } from '../src/shared/preview'

const px = (r: number, g: number, b: number, a: object) => {
  const out = new Float32Array(3)
  adjustPixel(r, g, b, a, out)
  return Array.from(out)
}

describe('preview adjustments', () => {
  it('neutral settings leave pixels unchanged', () => {
    const [r, g, b] = px(0.4, 0.5, 0.6, {})
    expect(r).toBeCloseTo(0.4, 2)
    expect(g).toBeCloseTo(0.5, 2)
    expect(b).toBeCloseTo(0.6, 2)
  })
  it('exposure brightens, negative darkens', () => {
    expect(px(0.4, 0.4, 0.4, { exposure: 1 })[0]).toBeGreaterThan(0.5)
    expect(px(0.4, 0.4, 0.4, { exposure: -1 })[0]).toBeLessThan(0.35)
  })
  it('warmer temperature raises red and lowers blue', () => {
    const [r, , b] = px(0.5, 0.5, 0.5, { temperature: 50 })
    expect(r).toBeGreaterThan(0.5)
    expect(b).toBeLessThan(0.5)
  })
  it('negative highlights darken bright pixels more than dark ones', () => {
    const bright = 0.9 - px(0.9, 0.9, 0.9, { highlights: -80 })[0]
    const dark = 0.2 - px(0.2, 0.2, 0.2, { highlights: -80 })[0]
    expect(bright).toBeGreaterThan(0.05)
    expect(dark).toBeLessThan(0.01)
  })
  it('saturation -100 makes grey', () => {
    const [r, g, b] = px(0.8, 0.3, 0.2, { saturation: -100 })
    expect(Math.abs(r - g)).toBeLessThan(0.01)
    expect(Math.abs(g - b)).toBeLessThan(0.01)
  })
  it('masks limit where a layer applies', () => {
    const pixels = new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255])
    renderPreview(pixels, [{ adjustments: { exposure: 1 }, mask: new Float32Array([1, 0]) }])
    expect(pixels[0]).toBeGreaterThan(120)
    expect(pixels[4]).toBe(100)
  })
})
