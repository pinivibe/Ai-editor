import { describe, expect, it } from 'vitest'
import { backgroundMask, maskCoverage } from './generative'

describe('backgroundMask', () => {
  it('repaints everything except the subject, never the subject itself', () => {
    const w = 100
    const h = 80
    const subject = new Float32Array(w * h)
    // A person-shaped block with a small hole (a speck SAM missed) in the middle.
    for (let y = 20; y < 70; y++) for (let x = 40; x < 60; x++) subject[y * w + x] = 1
    subject[45 * w + 50] = 0
    const bg = backgroundMask(subject, w, h)
    for (let y = 20; y < 70; y++) for (let x = 40; x < 60; x++) expect(bg[y * w + x]).toBe(0)
    expect(bg[5 * w + 5]).toBe(1)
    expect(bg[75 * w + 95]).toBe(1)
    const cov = maskCoverage(bg)
    expect(cov).toBeGreaterThan(0.8)
    expect(cov).toBeLessThan(0.88)
  })
})
