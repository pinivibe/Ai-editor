import { describe, expect, it } from 'vitest'
import { patchLayers } from '../src/renderer/src/generative'
import { ZERO_ADJUSTMENTS, type PointEdit } from '../src/shared/types'

const pin = (id: string, extra: Partial<PointEdit> = {}): PointEdit => ({
  id, x: 0.5, y: 0.5, scope: 'local', thread: [], adjustments: {}, feather: 0.01, enabled: true, status: 'applied', ...extra
})
const mask = new Float32Array([1])

describe('patchLayers', () => {
  it('is null when nothing changed since painting', () => {
    const local = pin('a', { adjustments: { exposure: 1 } })
    const patch = pin('g', { gen: { kind: 'paint', description: 'x', status: 'ready', baked: { ...ZERO_ADJUSTMENTS }, bakedLocal: { a: { exposure: 1 } } } })
    expect(patchLayers([local, patch], patch, { ...ZERO_ADJUSTMENTS }, () => mask)).toBeNull()
  })
  it('applies only the change of local pins, in full for pins the patch never saw', () => {
    const a = pin('a', { adjustments: { exposure: 1.5 } })
    const b = pin('b', { adjustments: { contrast: 20 } })
    const patch = pin('g', { gen: { kind: 'paint', description: 'x', status: 'ready', baked: { ...ZERO_ADJUSTMENTS }, bakedLocal: { a: { exposure: 1 } } } })
    const look = { ...ZERO_ADJUSTMENTS, temperature: 10 }
    const out = patchLayers([a, b, patch], patch, look, () => mask)!
    expect(out.map((l) => l.adjustments)).toEqual([{ temperature: 10 }, { exposure: 0.5 }, { contrast: 20 }])
    expect(out[1].mask).toBe(mask)
  })
})
