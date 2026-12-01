import { describe, expect, it } from 'vitest'
import { applyDetail } from '../src/renderer/src/detail'

const img = (w: number, h: number, f: (x: number, y: number) => number) => {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = f(x, y)
      data.set([v, v, v, 255], (y * w + x) * 4)
    }
  return { width: w, height: h, data } as unknown as ImageData
}
const row = (im: ImageData, y: number) => Array.from({ length: im.width }, (_, x) => im.data[(y * im.width + x) * 4])

describe('applyDetail', () => {
  it('does nothing at zero', () => {
    const a = img(8, 8, (x) => (x < 4 ? 50 : 200))
    const before = Array.from(a.data)
    applyDetail(a, 0, 0)
    expect(Array.from(a.data)).toEqual(before)
  })

  it('sharpening adds contrast at an edge', () => {
    const a = img(16, 4, (x) => (x < 8 ? 80 : 160))
    applyDetail(a, 100, 0)
    const r = row(a, 2)
    expect(r[7]).toBeLessThan(80)
    expect(r[8]).toBeGreaterThan(160)
    expect(r[0]).toBe(80)
  })

  it('noise reduction smooths small noise but keeps a strong edge', () => {
    const noise = (x: number, y: number) => ((x * 7 + y * 13) % 5) - 2
    const a = img(32, 32, (x, y) => (x < 16 ? 60 : 200) + noise(x, y) * 3)
    const spread = (im: ImageData) => {
      const r = row(im, 10).slice(2, 13)
      return Math.max(...r) - Math.min(...r)
    }
    const before = spread(a)
    applyDetail(a, 0, 100)
    expect(spread(a)).toBeLessThan(before)
    const r = row(a, 10)
    expect(r[3]).toBeLessThan(80)
    expect(r[28]).toBeGreaterThan(180)
  })
})
