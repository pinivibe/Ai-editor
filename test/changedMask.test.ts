import { describe, expect, it } from 'vitest'
import { boxAreaMask, changedMask } from '../src/renderer/src/generative'

describe('changedMask', () => {
  it('keeps the new thing and drops a re-drawn face around it', () => {
    const w = 200, h = 120
    const orig = new Uint8ClampedArray(w * h * 4)
    const painted = new Uint8ClampedArray(w * h * 4)
    let seed = 1
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const o = (j * w + i) * 4
        const skin = [200, 160, 140]
        const inGlasses = i >= 60 && i < 140 && j >= 40 && j < 70
        for (let c = 0; c < 3; c++) {
          orig[o + c] = skin[c] + (rnd() - 0.5) * 20
          // The image AI re-draws the skin slightly differently everywhere, and adds dark glasses.
          painted[o + c] = inGlasses ? 25 : skin[c] + 6 + (rnd() - 0.5) * 20
        }
        orig[o + 3] = painted[o + 3] = 255
      }
    const m = changedMask(orig, painted, w, h)
    expect(m[55 * w + 100]).toBeGreaterThan(0.95)
    expect(m[10 * w + 20]).toBeLessThan(0.05)
    expect(m[100 * w + 180]).toBeLessThan(0.05)
  })
})

describe('boxAreaMask', () => {
  it('covers the box and nothing far outside it', () => {
    const m = boxAreaMask(100, 100, [0.3, 0.4, 0.7, 0.5])
    expect(m[45 * 100 + 50]).toBe(1)
    expect(m[80 * 100 + 50]).toBe(0)
    expect(m[45 * 100 + 5]).toBe(0)
  })
})
