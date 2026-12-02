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

import { eyeMask, teethMask } from '../src/renderer/src/retouch'

/** A tiny synthetic face: skin everywhere, then features painted on. */
function face(w: number, h: number) {
  const px = new Uint8ClampedArray(w * h * 4)
  const set = (i: number, j: number, c: [number, number, number]) => {
    const o = (j * w + i) * 4
    px[o] = c[0]
    px[o + 1] = c[1]
    px[o + 2] = c[2]
    px[o + 3] = 255
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(i, j, [205, 155, 125])
  return { px, set }
}

describe('eyeMask', () => {
  const w = 300
  const h = 200
  const { px, set } = face(w, h)
  const ex = 150
  const ey = 100
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const e = ((i - ex) / 22) ** 2 + ((j - ey) / 9) ** 2
      const d = Math.hypot(i - ex, j - ey)
      if (e <= 1) set(i, j, d < 3 ? [15, 12, 10] : d < 8 ? [95, 65, 45] : [232, 228, 222])
      // Shadowed skin just under the eye (same colour, darker) and a shiny highlight on the lid.
      else if (j > ey + 9 && j < ey + 16 && Math.abs(i - ex) < 20) set(i, j, [150, 113, 91])
      else if (j < ey - 10 && j > ey - 14 && Math.abs(i - ex) < 6) set(i, j, [245, 215, 200])
    }
  const m = eyeMask(px, w, h, ex / w, ey / h, 0.1)!
  const at = (i: number, j: number) => m[j * w + i]

  it('covers the iris and the white of the eye', () => {
    expect(m).not.toBeNull()
    expect(at(ex + 5, ey)).toBeGreaterThan(0.8)
    expect(at(ex + 15, ey)).toBeGreaterThan(0.8)
    expect(at(ex - 15, ey + 2)).toBeGreaterThan(0.8)
  })

  it('leaves skin, shadows under the eye and lid highlights alone', () => {
    expect(at(ex + 28, ey)).toBeLessThan(0.05)
    expect(at(ex, ey + 13)).toBeLessThan(0.05)
    expect(at(ex, ey - 12)).toBeLessThan(0.05)
    expect(at(ex, ey + 25)).toBe(0)
  })

  it('finds nothing when clicking on plain skin', () => {
    expect(eyeMask(px, w, h, 40 / w, 40 / h, 0.03)).toBeNull()
  })
})

describe('teethMask', () => {
  const w = 300
  const h = 200
  const { px, set } = face(w, h)
  const mx = 150
  const my = 100
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const e = ((i - mx) / 40) ** 2 + ((j - my) / 16) ** 2
      if (e <= 0.55) {
        // Teeth, a little yellow, with dark gaps between them and between the rows.
        const gap = (i - mx + 400) % 10 === 0 || j === my
        set(i, j, gap ? [70, 35, 35] : [228, 218, 190])
      } else if (e <= 1) set(i, j, [185, 85, 85]) // lips
      // A specular highlight on the chin and a light patch on the cheek, both near-neutral.
      else if (Math.hypot(i - mx, j - (my + 30)) < 4) set(i, j, [250, 245, 238])
      else if (Math.hypot(i - (mx + 48), j - (my - 10)) < 5) set(i, j, [238, 222, 205])
    }
  const m = teethMask(px, w, h, mx / w, my / h, 0.25)!
  const at = (i: number, j: number) => m[j * w + i]

  it('covers all the teeth, across the gaps between them', () => {
    expect(m).not.toBeNull()
    for (const i of [mx - 22, mx - 13, mx + 4, mx + 16, mx + 24]) {
      expect(at(i, my - 4)).toBeGreaterThan(0.8)
      expect(at(i, my + 4)).toBeGreaterThan(0.8)
    }
  })

  it('leaves the lips, skin and highlights elsewhere alone', () => {
    expect(at(mx, my - 14)).toBeLessThan(0.05)
    expect(at(mx, my + 30)).toBe(0)
    expect(at(mx + 48, my - 10)).toBe(0)
    expect(at(mx + 60, my)).toBe(0)
  })

  it('finds nothing when clicking on skin', () => {
    expect(teethMask(px, w, h, 30 / w, 30 / h, 0.05)).toBeNull()
  })
})
