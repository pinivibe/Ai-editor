import { describe, expect, it } from 'vitest'
import { DEFAULT_COPY_GROUPS, captureEdits, fitCrop, describeCopy, normalizeGroups, pasteEdits } from '../src/shared/copyEdits'
import { emptyEdits, type PhotoEdits, type PointEdit } from '../src/shared/types'
import { effectiveGlobal } from '../src/shared/xmp'

const pin = (over: Partial<PointEdit>): PointEdit => ({
  id: 'p1',
  x: 0.5,
  y: 0.5,
  scope: 'local',
  thread: [],
  adjustments: { exposure: 0.5 },
  feather: 0.04,
  enabled: true,
  status: 'applied',
  ...over
})

function source(): PhotoEdits {
  const e = emptyEdits()
  e.global = { ...e.global, exposure: 0.4, temperature: 12, curveDarks: -10, sharpening: 20 }
  e.points = [
    pin({ id: 'g', scope: 'global', adjustments: { exposure: 0.2, saturation: -15 } }),
    pin({ id: 'sky', maskPng: 'data:image/png;base64,AAAA' }),
    pin({ id: 'hat', gen: { kind: 'paint', description: 'hat', status: 'ready', file: 'x.png' } })
  ]
  e.crs = { SplitToningShadowHue: '210' }
  e.look = { id: 't1', name: 'Warm film', before: { ...e.global, exposure: 0 } }
  e.lens = { profile: true } as PhotoEdits['lens']
  e.geometry = { angle: 2, crop: { left: 0, top: 0, right: 1, bottom: 1 } }
  return e
}
let n = 0
const id = () => `new${++n}`

describe('copy edits', () => {
  it('copies the effective whole-photo look by default, not local, crop or AI edits', () => {
    const c = captureEdits(source(), DEFAULT_COPY_GROUPS, { name: 'A.jpg', path: '/a.jpg' })
    expect(c.values.exposure).toBeCloseTo(0.6)
    expect(c.values.saturation).toBe(-15)
    expect(c.crs).toEqual({ SplitToningShadowHue: '210' })
    expect(c.locals).toBeUndefined()
    expect(c.geometry).toBeUndefined()
    const out = pasteEdits(emptyEdits(), c, id)
    expect(effectiveGlobal(out)).toMatchObject({ exposure: expect.closeTo(0.6), temperature: 12, saturation: -15, curveDarks: -10, sharpening: 20 })
    expect(out.points).toHaveLength(0)
    expect(out.geometry).toBeUndefined()
    expect(out.look?.name).toBe('Warm film')
    expect(out.lens).toEqual({ profile: true })
  })

  it('matches the look even when the target has its own whole-photo comment edit', () => {
    const c = captureEdits(source(), DEFAULT_COPY_GROUPS, { name: 'A.jpg', path: '/a.jpg' })
    const t = emptyEdits()
    t.points = [pin({ id: 'mine', scope: 'global', adjustments: { exposure: -0.5 } })]
    const out = pasteEdits(t, c, id)
    expect(effectiveGlobal(out).exposure).toBeCloseTo(0.6)
    expect(out.points.map((p) => p.id)).toEqual(['mine'])
  })

  it('copies only the chosen groups and leaves the rest of the target alone', () => {
    const c = captureEdits(source(), ['color'], { name: 'A.jpg', path: '/a.jpg' })
    const t = emptyEdits()
    t.global.exposure = -1
    t.crs = { Keep: '1' }
    const out = pasteEdits(t, c, id)
    expect(out.global.exposure).toBe(-1)
    expect(out.global.temperature).toBe(12)
    expect(out.crs).toEqual({ Keep: '1' })
    expect(describeCopy(c)).toBe('colour')
  })

  it('copies local edits and crop when chosen; pasting twice replaces instead of stacking', () => {
    const c = captureEdits(source(), [...DEFAULT_COPY_GROUPS, 'local', 'crop'], { name: 'A.jpg', path: '/a.jpg' })
    expect(c.locals?.map((p) => p.copiedFrom)).toEqual(['/a.jpg#sky'])
    const once = pasteEdits(emptyEdits(), c, id)
    const twice = pasteEdits(once, c, id)
    expect(twice.points).toHaveLength(1)
    expect(twice.points[0].maskPng).toBe('data:image/png;base64,AAAA')
    expect(twice.points[0].id).not.toBe('sky')
    expect(twice.points[0].id).toBe(once.points[0].id)
    expect(twice.geometry).toEqual({ angle: 2, crop: { left: 0, top: 0, right: 1, bottom: 1 } })
    expect(describeCopy(c)).toBe('the whole look plus local edits and crop and straighten')
  })

  it('copying again from the same photo drops pasted edits deleted there since', () => {
    const src = source()
    const c1 = captureEdits(src, ['local'], { name: 'A.jpg', path: '/a.jpg' })
    const b = pasteEdits(emptyEdits(), c1, id)
    b.points.push(pin({ id: 'own' }))
    src.points = src.points.filter((p) => p.id !== 'sky')
    const c2 = captureEdits(src, ['local'], { name: 'A.jpg', path: '/a.jpg' })
    expect(pasteEdits(b, c2, id).points.map((p) => p.id)).toEqual(['own'])
  })

  it('a copy with no preset removes the target preset, and keeps an undo point for the look', () => {
    const plain = emptyEdits()
    const c = captureEdits(plain, DEFAULT_COPY_GROUPS, { name: 'B.jpg', path: '/b.jpg' })
    const out = pasteEdits(source(), c, id)
    expect(out.crs).toBeUndefined()
    expect(out.look).toBeUndefined()
    expect(out.crsHistory).toContain('SplitToningShadowHue')
  })

  it('normalizes stored group choices', () => {
    expect(normalizeGroups(null)).toEqual(DEFAULT_COPY_GROUPS)
    expect(normalizeGroups(['crop', 'bogus', 'light'])).toEqual(['light', 'crop'])
  })

  it('pasting local edits back onto their source replaces the originals', () => {
    const src = source()
    const c = captureEdits(src, ['local'], { name: 'A.jpg', path: '/a.jpg' })
    const out = pasteEdits(src, c, id, { path: '/a.jpg' })
    expect(out.points.filter((p) => p.scope === 'local' && !p.gen)).toHaveLength(1)
  })

  it('refits an aspect-locked crop for a photo of other proportions', () => {
    // A square crop on a 3:2 photo, pasted on a 2:3 photo.
    const r = fitCrop({ left: 1 / 6, top: 0, right: 5 / 6, bottom: 1 }, 1, 2 / 3)
    expect(((r.right - r.left) * 2) / ((r.bottom - r.top) * 3)).toBeCloseTo(1)
    expect(r.left).toBeGreaterThanOrEqual(0)
    expect(r.bottom).toBeLessThanOrEqual(1)
  })
})

describe('copy edits with the colour mixer and grading', () => {
  it('copies colour mixer and colour grading with the colour group', async () => {
    const { GROUP_KEYS } = await import('../src/shared/copyEdits')
    const { ADJUSTMENT_RANGES } = await import('../src/shared/types')
    const keys = GROUP_KEYS.color!
    for (const k of ['hueRed', 'satMagenta', 'lumAqua', 'gradeShadowHue', 'gradeHighLum', 'gradeGlobalSat', 'gradeBlending', 'gradeBalance']) expect(keys).toContain(k)
    for (const k of keys) expect(ADJUSTMENT_RANGES[k]).toBeDefined()
  })
})
