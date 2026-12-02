import { describe, expect, it } from 'vitest'
import { anchoredCam, clampCam, fitZoom, photoPointAt, stepTowards, tilesInView, wheelZoom } from '../src/renderer/src/zoomMath'

const f = { fullW: 6000, fullH: 4000, w: 1200, h: 800 }

describe('zoom maths', () => {
  it('fits the photo', () => {
    expect(fitZoom(f)).toBeCloseTo(0.2)
  })

  it('keeps the view on the photo', () => {
    const c = clampCam({ z: 1, cx: 0, cy: 2 }, f)
    expect(c.cx).toBeCloseTo(0.1)
    expect(c.cy).toBeCloseTo(0.9)
  })

  it('zooming around a point keeps that point under the mouse', () => {
    const start = { z: 0.5, cx: 0.5, cy: 0.5 }
    const p = photoPointAt(start, 0.3, 0.6, f)
    const c = anchoredCam(1, { fx: 0.3, fy: 0.6, ...p }, f)
    const q = photoPointAt(c, 0.3, 0.6, f)
    expect(q.px).toBeCloseTo(p.px)
    expect(q.py).toBeCloseTo(p.py)
  })

  it('wheel zoom is continuous, snaps to 100% and stops at fit', () => {
    expect(wheelZoom(0.5, -10, 0.2)).toBeGreaterThan(0.5)
    expect(wheelZoom(0.5, -10, 0.2)).toBeLessThan(0.53)
    expect(wheelZoom(0.9, -100, 0.2)).toBe(1)
    expect(wheelZoom(0.21, 300, 0.2)).toBe(0.2)
  })

  it('eases to the target and arrives exactly', () => {
    let cam = { z: 0.2, cx: 0.5, cy: 0.5 }
    const target = { z: 1, cx: 0.3, cy: 0.4 }
    let frames = 0
    for (; frames < 200; frames++) {
      const s = stepTowards(cam, target, 16, f, null)
      cam = s.cam
      if (s.done) break
    }
    expect(cam).toEqual(target)
    // About a third of a second at 60fps.
    expect(frames).toBeLessThan(40)
  })

  it('lists the tiles in view, centre first', () => {
    const t = tilesInView({ z: 1, cx: 0.5, cy: 0.5 }, f, 256)
    // 1200x800 at 100% around the centre: x 2400-3600, y 1600-2400.
    expect(t.length).toBe(6 * 4)
    const xs = t.map((q) => q.tx)
    expect(Math.min(...xs)).toBe(9)
    expect(Math.max(...xs)).toBe(14)
    expect([11, 12]).toContain(t[0].tx)
    expect([6, 7, 8, 9]).toContain(t[0].ty)
  })
})

describe('anchored zoom after a resize', () => {
  it('finishes when the target is recomputed from the anchor for the new size', () => {
    const a = { fx: 0.8, fy: 0.3, ...photoPointAt({ z: 0.3, cx: 0.5, cy: 0.5 }, 0.8, 0.3, f) }
    const g = { ...f, w: 1000 }
    const target = anchoredCam(1, a, g)
    let cam = clampCam({ z: 0.3, cx: 0.5, cy: 0.5 }, g)
    let done = false
    for (let i = 0; i < 200 && !done; i++) ({ cam, done } = stepTowards(cam, target, 16, g, a))
    expect(done).toBe(true)
  })
})
