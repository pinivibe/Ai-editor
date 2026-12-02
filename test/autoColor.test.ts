import { describe, expect, it } from 'vitest'
import { autoColor, protectSkin, samplePixels, solveWhiteBalance } from '../src/shared/autoColor'
import { renderPreview } from '../src/shared/preview'

/** A synthetic scene: grey card, white, black, blue sky, green grass, a skin patch. */
function scene(): { px: Uint8ClampedArray; w: number; h: number } {
  const w = 120
  const h = 80
  const px = new Uint8ClampedArray(w * h * 4)
  const patches: Array<[number, number, number]> = [
    [118, 118, 118],
    [200, 200, 200],
    [40, 40, 40],
    [110, 150, 210],
    [70, 120, 50],
    [215, 165, 140],
    [150, 150, 150],
    [235, 235, 235]
  ]
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = patches[Math.floor(x / 30) + 4 * Math.floor(y / 40)]
      const o = (y * w + x) * 4
      const n = ((x * 7 + y * 13) % 9) - 4
      px[o] = p[0] + n
      px[o + 1] = p[1] + n
      px[o + 2] = p[2] + n
      px[o + 3] = 255
    }
  return { px, w, h }
}

describe('auto colour', () => {
  it('solves the white balance that neutralises a grey', () => {
    const wb = solveWhiteBalance({ r: 1.25, g: 1, b: 0.7 })
    expect(wb.temperature).toBeLessThan(-10)
  })
  it('undoes a colour cast it is given', () => {
    const { px, w, h } = scene()
    const castOnly = new Uint8ClampedArray(px)
    renderPreview(castOnly, [{ adjustments: { temperature: -30, tint: -20 } }])
    const clean = autoColor(samplePixels(px, w, h)).adjustments
    const fixed = autoColor(samplePixels(castOnly, w, h)).adjustments
    // The correction moves back the way the cast went (warmer, more magenta), by a similar amount.
    expect((fixed.temperature ?? 0) - (clean.temperature ?? 0)).toBeGreaterThan(18)
    expect((fixed.tint ?? 0) - (clean.tint ?? 0)).toBeGreaterThan(12)
  })
  it('brightens an underexposed photo and darkens an overexposed one', () => {
    const { px, w, h } = scene()
    const dark = new Uint8ClampedArray(px)
    renderPreview(dark, [{ adjustments: { exposure: -1.5 } }])
    expect(autoColor(samplePixels(dark, w, h)).adjustments.exposure ?? 0).toBeGreaterThan(0.6)
    const bright = new Uint8ClampedArray(px)
    renderPreview(bright, [{ adjustments: { exposure: 1 } }])
    expect(autoColor(samplePixels(bright, w, h)).adjustments.exposure ?? 0).toBeLessThan(0)
  })
  it('pulls orange skin back into the natural range with the colour mixer only', () => {
    const { px, w, h } = scene()
    const s = samplePixels(px, w, h)
    const res = protectSkin(s, { saturation: 100 }, [{ box: [0.25, 0.5, 0.5, 1] }])
    expect(res.adjustments.satOrange ?? 0).toBeLessThan(0)
    expect(res.adjustments.saturation).toBe(100)
    expect(res.skin!.chroma).toBeLessThan(0.115)
  })
})
