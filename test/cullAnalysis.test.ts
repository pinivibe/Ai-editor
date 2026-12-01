import { describe, expect, it } from 'vitest'
import { SIG_H, SIG_W, blurryFlags, burstBatches, groupBursts, sharpness, type PhotoStats } from '../src/renderer/src/cullAnalysis'

const sig = (f: (x: number, y: number) => number) => {
  const a = new Float32Array(SIG_W * SIG_H)
  for (let y = 0; y < SIG_H; y++) for (let x = 0; x < SIG_W; x++) a[y * SIG_W + x] = f(x, y)
  return a
}
const st = (s: Float32Array, sharp = 20): PhotoStats => ({ sig: s, sharp })

describe('culling checks', () => {
  it('groups near-identical neighbours into bursts', () => {
    const a = sig((x) => (x < 16 ? -1 : 1))
    const a2 = sig((x) => (x < 17 ? -1 : 1))
    const b = sig((_x, y) => (y < 12 ? -1 : 1))
    expect(groupBursts([st(a), st(a2), st(a), st(b), st(a)])).toEqual([0, 0, 0, -1, -1])
  })

  it('keeps bursts together in batches', () => {
    expect(burstBatches([-1, 0, 0, 0, -1, 1, 1], 4)).toEqual([[0, 1, 2, 3], [4, 5, 6]])
    // A burst longer than a batch is split.
    expect(burstBatches([0, 0, 0, 0, 0], 2)).toEqual([[0, 1], [2, 3], [4]])
  })

  it('finds blur', () => {
    const w = 60
    const h = 40
    const sharp = new Float32Array(w * h).map((_v, i) => ((i % w) + Math.floor(i / w)) % 2 ? 200 : 50)
    const soft = new Float32Array(w * h).map((_v, i) => 100 + (i % w))
    expect(sharpness(sharp, w, h)).toBeGreaterThan(sharpness(soft, w, h) * 10)
    expect(blurryFlags([st(sig(() => 0), 30), st(sig(() => 0), 28), st(sig(() => 0), 5)])).toEqual([false, false, true])
  })
})
