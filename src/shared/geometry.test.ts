import { describe, expect, it } from 'vitest'
import { cropCorners, cropPixels, inscribedScale, isIdentity, lensSettings, FULL_CROP } from './geometry'
import { copyKey, copyNumber, realPath, stateStem } from './photoKey'

describe('geometry', () => {
  it('no rotation keeps the full frame', () => {
    expect(inscribedScale(3000, 2000, 0)).toBe(1)
    expect(cropPixels(3000, 2000, { angle: 0, crop: FULL_CROP })).toEqual({ left: 0, top: 0, right: 3000, bottom: 2000 })
    expect(isIdentity({ angle: 0, crop: FULL_CROP })).toBe(true)
  })
  it('rotated crop stays inside the photo', () => {
    const g = { angle: 5, crop: FULL_CROP }
    for (const [x, y] of cropCorners(3000, 2000, g)) {
      expect(x).toBeGreaterThanOrEqual(-1e-9)
      expect(x).toBeLessThanOrEqual(1 + 1e-9)
      expect(y).toBeGreaterThanOrEqual(-1e-9)
      expect(y).toBeLessThanOrEqual(1 + 1e-9)
    }
    const p = cropPixels(3000, 2000, g)
    expect((p.right - p.left) / (p.bottom - p.top)).toBeCloseTo(1.5, 2)
  })
  it('a plain crop maps to pixels', () => {
    expect(cropPixels(1000, 500, { angle: 0, crop: { left: 0.1, top: 0.2, right: 0.9, bottom: 0.8 } })).toEqual({ left: 100, top: 100, right: 900, bottom: 400 })
  })
  it('lens distortion is off when masks must line up', () => {
    expect(lensSettings({ profile: true, chromatic: true }, true).LensProfileDistortionScale).toBe('0')
    expect(lensSettings({ profile: true, chromatic: false }, false).LensProfileDistortionScale).toBe('100')
    expect(lensSettings(undefined, false)).toEqual({})
    expect(lensSettings({ profile: false, chromatic: false }, false)).toEqual({ LensProfileEnable: '0', AutoLateralCA: '0' })
  })
})

describe('photo keys', () => {
  it('round-trips virtual copies', () => {
    const k = copyKey('C:\\shoot\\IMG_1.CR2', 2)
    expect(realPath(k)).toBe('C:\\shoot\\IMG_1.CR2')
    expect(copyNumber(k)).toBe(2)
    expect(stateStem(k)).toBe('IMG_1.CR2.copy2')
    expect(copyNumber('C:\\shoot\\IMG_1.CR2')).toBe(0)
    expect(stateStem('C:\\shoot\\IMG_1.CR2')).toBe('IMG_1.CR2')
  })
})
