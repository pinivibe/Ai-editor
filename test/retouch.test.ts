import { describe, expect, it } from 'vitest'
import { pickHealSource } from '../src/renderer/src/retouch'

describe('pickHealSource', () => {
  const w = 200
  const h = 120
  const px = new Uint8ClampedArray(w * h * 4).map((_v, i) => (i % 4 === 3 ? 255 : 120 + ((i * 7) % 11)))

  it('finds a source for a spot in the middle', () => {
    const s = pickHealSource(px, w, h, 100, 60, 8)
    expect(s).not.toBeNull()
    expect(Number.isFinite(s!.sx) && Number.isFinite(s!.sy)).toBe(true)
  })

  it('handles a spot at the very edge without reading outside the photo', () => {
    const s = pickHealSource(px, w, h, 100, 1, 8)
    if (s) {
      expect(s.sx - 1.7 * 8).toBeGreaterThanOrEqual(0)
      expect(s.sy + 1.7 * 8).toBeLessThan(h)
    }
  })
})
