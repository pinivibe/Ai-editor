// The fade of an edit into its surroundings: full strength inside the selection, then a smooth
// falloff with distance from it, reaching zero `radius` pixels out. Distance-based, so narrow
// selections fade just as smoothly as large ones, and borders keep full strength.

/** Chamfer (3-4) distance in pixels from every pixel to the nearest pixel with mask >= 0.5. */
export function distanceFrom(mask: Float32Array, w: number, h: number): Float32Array {
  const INF = 1e9
  const d = new Float32Array(w * h)
  for (let i = 0; i < d.length; i++) d[i] = mask[i] >= 0.5 ? 0 : INF
  const a = 1
  const b = Math.SQRT2
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      let v = d[i]
      if (v === 0) continue
      if (x > 0) v = Math.min(v, d[i - 1] + a)
      if (y > 0) {
        v = Math.min(v, d[i - w] + a)
        if (x > 0) v = Math.min(v, d[i - w - 1] + b)
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + b)
      }
      d[i] = v
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x
      let v = d[i]
      if (v === 0) continue
      if (x < w - 1) v = Math.min(v, d[i + 1] + a)
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + a)
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + b)
        if (x > 0) v = Math.min(v, d[i + w - 1] + b)
      }
      d[i] = v
    }
  }
  return d
}

/** Mask that keeps the selection and fades out smoothly over `blend` (fraction of the long edge). */
export function blendFalloff(mask: Float32Array, w: number, h: number, blend: number): Float32Array {
  const r = blend * Math.max(w, h)
  if (r < 1) return mask
  const d = distanceFrom(mask, w, h)
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) {
    const t = d[i] >= r ? 0 : 1 - d[i] / r
    out[i] = Math.max(mask[i], t * t * (3 - 2 * t))
  }
  return out
}
