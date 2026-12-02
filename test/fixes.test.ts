import { describe, expect, it } from 'vitest'
import { normalizeFixes, type RawFix } from '../src/shared/fixes'

const raw = (r: Partial<RawFix>): RawFix => ({
  category: 'light',
  title: 'Fix',
  why: '',
  apply: 'whole-photo',
  point: [0.5, 0.5],
  adjustments: {},
  instruction: '',
  crop: null,
  ...r
})

describe('normalizeFixes', () => {
  let n = 0
  const id = () => `f${n++}`

  it('keeps only the sliders a whole-photo fix changes, clamped', () => {
    const [f] = normalizeFixes([raw({ adjustments: { shadows: 300, exposure: 0, temperature: -12 } })], id)
    expect(f.apply).toBe('whole-photo')
    expect(f.adjustments).toEqual({ shadows: 100, temperature: -12 })
  })

  it('drops fixes that would do nothing', () => {
    expect(normalizeFixes([raw({ adjustments: { exposure: 0 } })], id)).toEqual([])
    expect(normalizeFixes([raw({ apply: 'area', instruction: '  ' })], id)).toEqual([])
    expect(normalizeFixes([raw({ title: '' , adjustments: { shadows: 10 } })], id)).toEqual([])
    expect(normalizeFixes([raw({ apply: 'crop', crop: { angle: 0, left: 0, top: 0, right: 1, bottom: 1 } })], id)).toEqual([])
  })

  it('clamps the point and keeps area instructions', () => {
    const [f] = normalizeFixes([raw({ apply: 'area', category: 'remove', instruction: 'remove this bottle', point: [1.4, -0.2] })], id)
    expect(f).toMatchObject({ apply: 'area', category: 'remove', instruction: 'remove this bottle', x: 1, y: 0 })
  })

  it('keeps one sensible crop', () => {
    const fixes = normalizeFixes(
      [
        raw({ apply: 'crop', crop: { angle: 40, left: 0.9, top: 0.05, right: 0.1, bottom: 0.95 } }),
        raw({ apply: 'crop', crop: { angle: 1, left: 0, top: 0, right: 1, bottom: 1 } })
      ],
      id
    )
    expect(fixes).toHaveLength(1)
    expect(fixes[0].geometry).toEqual({ angle: 15, crop: { left: 0.1, top: 0.05, right: 0.9, bottom: 0.95 } })
  })

  it('rejects a crop that keeps too little of the photo', () => {
    expect(normalizeFixes([raw({ apply: 'crop', crop: { angle: 0, left: 0.4, top: 0, right: 0.6, bottom: 1 } })], id)).toEqual([])
  })

  it('falls back to a known category', () => {
    const [f] = normalizeFixes([raw({ category: 'mystery', adjustments: { contrast: 10 } })], id)
    expect(f.category).toBe('light')
  })
})
