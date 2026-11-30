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

describe('change mask details', () => {
  it('fills the inside of an enclosed shape and covers box corners', async () => {
    const { changedMask: cm, boxAreaMask: bm, changeFound } = await import('../src/renderer/src/generative')
    const w = 100, h = 100
    const o = new Uint8ClampedArray(w * h * 4).fill(200)
    const p = new Uint8ClampedArray(o)
    // A dark ring (a lens frame) whose inside is unchanged.
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const d = Math.hypot(i - 50, j - 50)
      if (d > 20 && d < 25) for (let c = 0; c < 3; c++) p[(j * w + i) * 4 + c] = 20
    }
    const m = cm(o, p, w, h)
    expect(m[50 * w + 50]).toBeGreaterThan(0.95)
    expect(m[5 * w + 5]).toBeLessThan(0.05)
    const b = bm(1000, 1000, [0.3, 0.3, 0.7, 0.7])
    expect(b[320 * 1000 + 320]).toBeGreaterThan(0.5)
    expect(changeFound(new Float32Array(4), new Uint8Array([1, 1, 1, 1]))).toBe(false)
  })
})
