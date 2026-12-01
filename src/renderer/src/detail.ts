// Close-up rendering for zoom and compare: a region of the full-resolution preview with the
// photo's edits applied (sliders, point edits, AI layers) plus sharpening and noise reduction,
// which only make sense to look at near 100%.

import { renderPreview, type PreviewLayer } from '@shared/preview'

export interface RegionRequest {
  /** Full-resolution source image. */
  img: HTMLImageElement
  /** Region in 0-1 coordinates of the photo. */
  u0: number
  v0: number
  u1: number
  v1: number
  outW: number
  outH: number
  /** Layers with masks at mw x mh (the working size). */
  layers: PreviewLayer[]
  mw: number
  mh: number
  /** AI layers already on the photo (full-frame transparent images) and their look fixes. */
  overlays: Array<{ img: HTMLImageElement; layers: PreviewLayer[] | null }>
  /** Sharpening (-40..110, relative) and noise reduction (0..100). */
  sharpening: number
  noiseReduction: number
}

export function renderRegion(r: RegionRequest): ImageData {
  const { img, u0, v0, u1, v1, outW, outH, mw, mh } = r
  const c = document.createElement('canvas')
  c.width = outW
  c.height = outH
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  // Areas outside the photo (when zoomed out past its edge) stay dark.
  ctx.fillStyle = '#111'
  ctx.fillRect(0, 0, outW, outH)
  const sx0 = Math.max(0, u0)
  const sy0 = Math.max(0, v0)
  const sx1 = Math.min(1, u1)
  const sy1 = Math.min(1, v1)
  const dx = ((sx0 - u0) / (u1 - u0)) * outW
  const dy = ((sy0 - v0) / (v1 - v0)) * outH
  const dw = ((sx1 - sx0) / (u1 - u0)) * outW
  const dh = ((sy1 - sy0) / (v1 - v0)) * outH
  if (dw <= 0 || dh <= 0) return ctx.getImageData(0, 0, outW, outH)
  ctx.drawImage(img, sx0 * iw, sy0 * ih, (sx1 - sx0) * iw, (sy1 - sy0) * ih, dx, dy, dw, dh)

  const sample = (m: Float32Array): Float32Array => {
    const out = new Float32Array(outW * outH)
    for (let j = 0; j < outH; j++) {
      const v = v0 + ((j + 0.5) / outH) * (v1 - v0)
      const my = Math.min(mh - 1, Math.max(0, Math.floor(v * mh)))
      for (let i = 0; i < outW; i++) {
        const u = u0 + ((i + 0.5) / outW) * (u1 - u0)
        const mx = Math.min(mw - 1, Math.max(0, Math.floor(u * mw)))
        out[j * outW + i] = m[my * mw + mx]
      }
    }
    return out
  }
  const id = ctx.getImageData(0, 0, outW, outH)
  renderPreview(id.data, r.layers.map((l) => ({ adjustments: l.adjustments, mask: l.mask ? sample(l.mask) : undefined })))
  ctx.putImageData(id, 0, 0)
  for (const o of r.overlays) {
    const oc = document.createElement('canvas')
    oc.width = outW
    oc.height = outH
    const octx = oc.getContext('2d', { willReadFrequently: true })!
    octx.imageSmoothingQuality = 'high'
    const ow = o.img.naturalWidth
    const oh = o.img.naturalHeight
    octx.drawImage(o.img, sx0 * ow, sy0 * oh, (sx1 - sx0) * ow, (sy1 - sy0) * oh, dx, dy, dw, dh)
    if (o.layers) {
      const od = octx.getImageData(0, 0, outW, outH)
      renderPreview(od.data, o.layers.map((l) => ({ adjustments: l.adjustments, mask: l.mask ? sample(l.mask) : undefined })))
      octx.putImageData(od, 0, 0)
    }
    ctx.drawImage(oc, 0, 0)
  }
  const out = ctx.getImageData(0, 0, outW, outH)
  // Detail is shown at its real strength only near 1:1; scaled down it would be invisible anyway.
  const scale = dw / Math.max(1, (sx1 - sx0) * iw)
  if (scale >= 0.5) applyDetail(out, r.sharpening, r.noiseReduction, scale)
  return out
}

/**
 * Preview of Camera Raw sharpening (unsharp mask on brightness) and noise reduction (edge-aware
 * smoothing of brightness). An approximation: the exported file uses Camera Raw's own.
 */
export function applyDetail(img: ImageData, sharpening: number, noiseReduction: number, scale = 1): void {
  if (!sharpening && !noiseReduction) return
  const { width: w, height: h, data } = img
  const n = w * h
  const lum = new Float32Array(n)
  for (let i = 0; i < n; i++) lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
  const r = Math.max(1, Math.round(scale))
  const blur = boxBlur(lum, w, h, r)
  const nr = Math.max(0, Math.min(100, noiseReduction)) / 100
  const amount = Math.max(-40, Math.min(110, sharpening)) / 100
  for (let i = 0; i < n; i++) {
    const L = lum[i]
    const B = blur[i]
    const diff = L - B
    let target = L
    if (nr > 0) {
      // Smooth small differences (noise) and keep real edges.
      const t = Math.min(1, Math.abs(diff) / (6 + 30 * nr))
      target = L - diff * nr * (1 - t)
    }
    if (amount) target += diff * amount * 1.6
    const d = target - L
    if (!d) continue
    const o = i * 4
    data[o] = clamp(data[o] + d)
    data[o + 1] = clamp(data[o + 1] + d)
    data[o + 2] = clamp(data[o + 2] + d)
  }
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  for (let j = 0; j < h; j++) {
    let s = 0
    let c = 0
    for (let k = 0; k <= Math.min(w - 1, r); k++) {
      s += src[j * w + k]
      c++
    }
    for (let i = 0; i < w; i++) {
      tmp[j * w + i] = s / c
      const add = i + r + 1
      const rem = i - r
      if (add < w) {
        s += src[j * w + add]
        c++
      }
      if (rem >= 0) {
        s -= src[j * w + rem]
        c--
      }
    }
  }
  for (let i = 0; i < w; i++) {
    let s = 0
    let c = 0
    for (let k = 0; k <= Math.min(h - 1, r); k++) {
      s += tmp[k * w + i]
      c++
    }
    for (let j = 0; j < h; j++) {
      out[j * w + i] = s / c
      const add = j + r + 1
      const rem = j - r
      if (add < h) {
        s += tmp[add * w + i]
        c++
      }
      if (rem >= 0) {
        s -= tmp[rem * w + i]
        c--
      }
    }
  }
  return out
}
