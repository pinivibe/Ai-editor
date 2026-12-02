import { describe, expect, it } from 'vitest'
import { boxMean, brushStroke, cleanMask, coverage, invertMask, maskOutline, refineEdges, subtractMask, unionMasks } from '@shared/maskOps'

function stepImage(w: number, h: number, edge: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const v = x >= edge ? 230 : 30
      d[o] = v
      d[o + 1] = v
      d[o + 2] = v
      d[o + 3] = 255
    }
  return d
}

describe('boxMean', () => {
  it('averages a constant to itself and keeps sums local', () => {
    const w = 9
    const h = 7
    const a = new Float32Array(w * h).fill(0.4)
    const m = boxMean(a, w, h, 2)
    for (const v of m) expect(v).toBeCloseTo(0.4, 5)
    const b = new Float32Array(w * h)
    b[3 * w + 4] = 1
    const mb = boxMean(b, w, h, 1)
    expect(mb[3 * w + 4]).toBeCloseTo(1 / 9, 5)
    expect(mb[0]).toBe(0)
  })
})

describe('refineEdges', () => {
  it('moves a blocky selection edge onto the photo edge', () => {
    const w = 1000
    const h = 40
    const edge = 500
    const img = stepImage(w, h, edge)
    // The model's selection starts 3 px too early (stair-step error).
    const mask = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = edge - 3; x < w; x++) mask[y * w + x] = 1
    const out = refineEdges(mask, img, w, h)
    const row = 20 * w
    expect(out[row + edge - 2]).toBeLessThan(0.3)
    expect(out[row + edge + 2]).toBeGreaterThan(0.9)
    // Far from the edge nothing changes.
    expect(out[row + 100]).toBe(0)
    expect(out[row + 900]).toBe(1)
  })
})

describe('mask combination', () => {
  it('adds, subtracts, inverts and measures coverage', () => {
    const a = Float32Array.from([1, 0, 0, 1])
    const b = Float32Array.from([0, 1, 0, 1])
    expect(Array.from(unionMasks(a, b))).toEqual([1, 1, 0, 1])
    expect(Array.from(subtractMask(a, b))).toEqual([1, 0, 0, 0])
    expect(Array.from(invertMask(a))).toEqual([0, 1, 1, 0])
    expect(coverage(a)).toBe(0.5)
  })
})

describe('cleanMask', () => {
  it('drops specks, keeps the main piece and fills pinholes', () => {
    const w = 100
    const h = 100
    const m = new Float32Array(w * h)
    for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) m[y * w + x] = 1
    m[50 * w + 50] = 0 // pinhole
    m[5 * w + 5] = 1 // speck
    const out = cleanMask(m, w, h, { minFrac: 0.001, holeFrac: 0.001 })
    expect(out[50 * w + 50]).toBe(1)
    expect(out[5 * w + 5]).toBe(0)
    // A speck that holds a keep point stays.
    const kept = cleanMask(m, w, h, { minFrac: 0.001, keep: [[0.055, 0.055]] })
    expect(kept[5 * w + 5]).toBe(1)
  })
})

describe('brush', () => {
  it('paints and erases along a stroke', () => {
    const w = 60
    const h = 20
    const m = new Float32Array(w * h)
    brushStroke(m, w, h, { x: 10, y: 10 }, { x: 50, y: 10 }, { radius: 4, hardness: 0.5, erase: false })
    expect(m[10 * w + 30]).toBe(1)
    expect(m[0]).toBe(0)
    brushStroke(m, w, h, { x: 30, y: 10 }, { x: 30, y: 10 }, { radius: 3, hardness: 0.8, erase: true })
    expect(m[10 * w + 30]).toBe(0)
    expect(m[10 * w + 45]).toBe(1)
  })

  it('auto mask keeps the brush from crossing an edge', () => {
    const w = 60
    const h = 20
    const img = stepImage(w, h, 30)
    const m = new Float32Array(w * h)
    brushStroke(m, w, h, { x: 26, y: 10 }, { x: 26, y: 10 }, { radius: 8, hardness: 0.9, erase: false, autoMask: { rgba: img } })
    expect(m[10 * w + 26]).toBe(1)
    expect(m[10 * w + 32]).toBe(0)
  })
})

describe('maskOutline', () => {
  it('marks only the border of the selection', () => {
    const w = 5
    const h = 5
    const m = new Float32Array(w * h)
    for (let y = 1; y < 4; y++) for (let x = 1; x < 4; x++) m[y * w + x] = 1
    const o = maskOutline(m, w, h)
    expect(o[2 * w + 2]).toBe(0)
    expect(o[1 * w + 1]).toBe(1)
    expect(o[0]).toBe(0)
  })
})
