import { describe, expect, it } from 'vitest'
import { adjustPixel, bakeLut, linearToOklab, lookupLut, renderPreview, srgbToLinear } from '../src/shared/preview'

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

describe('colour engine', () => {
  const lab = (r: number, g: number, b: number) => {
    const o = [0, 0, 0]
    linearToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), o)
    return o
  }
  it('white balance keeps greys grey-brightness and shifts in the right direction', () => {
    const [r, g, b] = px(0.5, 0.5, 0.5, { temperature: -40 })
    expect(b).toBeGreaterThan(r)
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(0.5, 1)
    const [, gm] = px(0.5, 0.5, 0.5, { tint: 40 })
    expect(gm).toBeLessThan(0.5)
  })
  it('tone sliders keep hue (no colour shift when brightening)', () => {
    const before = lab(0.7, 0.4, 0.3)
    const after = px(0.7, 0.4, 0.3, { shadows: 60, contrast: 30 })
    const a2 = lab(after[0], after[1], after[2])
    const h = (v: number[]) => Math.atan2(v[2], v[1])
    expect(Math.abs(h(a2) - h(before))).toBeLessThan(0.05)
  })
  it('colour mixer only touches its own colour', () => {
    const blue = px(0.2, 0.4, 0.85, { satBlue: -100 })
    expect(Math.max(...blue) - Math.min(...blue)).toBeLessThan(0.03)
    const red = px(0.85, 0.15, 0.15, { satBlue: -100 })
    expect(red[0]).toBeCloseTo(0.85, 2)
  })
  it('vibrance protects skin more than other colours', () => {
    const gain = (r: number, g: number, b: number) => {
      const a = lab(r, g, b)
      const o = px(r, g, b, { vibrance: 60 })
      const c = lab(o[0], o[1], o[2])
      return Math.hypot(c[1], c[2]) / Math.hypot(a[1], a[2])
    }
    expect(gain(0.85, 0.65, 0.55)).toBeLessThan(gain(0.45, 0.55, 0.75))
  })
  it('colour grading tints shadows and leaves highlights', () => {
    const dark = px(0.15, 0.15, 0.15, { gradeShadowHue: 220, gradeShadowSat: 60 })
    expect(dark[2]).toBeGreaterThan(dark[0] + 0.01)
    const bright = px(0.92, 0.92, 0.92, { gradeShadowHue: 220, gradeShadowSat: 60 })
    expect(Math.abs(bright[2] - bright[0])).toBeLessThan(0.01)
  })
  it('the fast lookup table matches the exact engine', () => {
    const a = { exposure: 0.4, contrast: 20, highlights: -30, temperature: 15, vibrance: 25, satOrange: -10, gradeShadowHue: 200, gradeShadowSat: 15 }
    const lut = bakeLut(a)
    const out = new Float32Array(3)
    let worst = 0
    // Everyday colours (the gamut's extreme corners interpolate a little less exactly).
    for (let i = 0; i < 400; i++) {
      const r = 0.1 + ((i * 0.618) % 1) * 0.8
      const g = 0.1 + ((i * 0.414) % 1) * 0.8
      const b = 0.1 + ((i * 0.732) % 1) * 0.8
      lookupLut(lut, r, g, b, out)
      const exact = px(r, g, b, a)
      worst = Math.max(worst, ...exact.map((v, c) => Math.abs(v - out[c])))
    }
    expect(worst).toBeLessThan(0.02)
  })
})
