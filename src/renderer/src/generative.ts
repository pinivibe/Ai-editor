// Making the "generative" part of a pin: preparing and compositing the crop an image model
// paints. Every result is a full-frame transparent PNG at the photo's
// full resolution, so it stacks as one layer over the Camera Raw render and leaves every pixel
// outside its area untouched.

import { ZERO_ADJUSTMENTS, type Adjustments, type PointEdit } from '@shared/types'
import { renderPreview, type PreviewLayer } from '@shared/preview'
import { blendMask, featherMask, loadImage, resampleMask } from './imageUtils'

/** Soft-edged round area centred on (x, y), `diameter` as a fraction of the long edge. */
export function areaMask(w: number, h: number, x: number, y: number, diameter: number): Float32Array {
  const out = new Float32Array(w * h)
  const r = (diameter / 2) * Math.max(w, h)
  const cx = x * w
  const cy = y * h
  const edge = Math.max(1, r * 0.15)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const d = Math.hypot(i - cx, j - cy)
      out[j * w + i] = d <= r - edge ? 1 : d >= r ? 0 : (r - d) / edge
    }
  }
  return out
}

/**
 * Soft-edged ellipse filling `box` ([left, top, right, bottom] fractions): where a new thing
 * goes, sized to it (sunglasses: over the eyes only), so nothing around it is repainted.
 */
export function boxAreaMask(w: number, h: number, box: [number, number, number, number]): Float32Array {
  const out = new Float32Array(w * h)
  const cx = ((box[0] + box[2]) / 2) * w
  const cy = ((box[1] + box[3]) / 2) * h
  // A rounded rectangle (superellipse) a little larger than the box, so the whole box, corners
  // included, is covered and the thing's edges and shadow fit.
  const rx = Math.max(2, ((box[2] - box[0]) / 2) * w * 1.3)
  const ry = Math.max(2, ((box[3] - box[1]) / 2) * h * 1.3)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const d = Math.pow(Math.pow(Math.abs(i - cx) / rx, 4) + Math.pow(Math.abs(j - cy) / ry, 4), 0.25)
      out[j * w + i] = d <= 0.92 ? 1 : d >= 1 ? 0 : (1 - d) / 0.08
    }
  }
  return out
}

/**
 * Where the painted crop really differs from the photo (0-1 per pixel). Used for additions so
 * only the new thing itself lands on the photo: anything the image AI merely re-drew (a face
 * next to the new sunglasses, skin, hair) stays the original pixels.
 */
export function changedMask(orig: Uint8ClampedArray, painted: Uint8ClampedArray, w: number, h: number): Float32Array {
  const diff = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const o = i * 4
    diff[i] = Math.max(Math.abs(painted[o] - orig[o]), Math.abs(painted[o + 1] - orig[o + 1]), Math.abs(painted[o + 2] - orig[o + 2]))
  }
  // Average over 5x5 so grain and re-drawn texture don't count, then threshold softly.
  const r = 2
  const avg = boxBlur(diff, w, h, r)
  const lo = 16
  const hi = 36
  const keep = new Float32Array(w * h)
  for (let i = 0; i < keep.length; i++) {
    const t = Math.min(1, Math.max(0, (avg[i] - lo) / (hi - lo)))
    keep[i] = t * t * (3 - 2 * t)
  }
  // Grow a little (whole object, its edges and soft shadow).
  const grown = maxFilter(keep, w, h, Math.max(2, Math.round(Math.max(w, h) * 0.006)))
  // Fill anything the new thing encloses (the inside of a lens, a ring, a frame), even where it
  // happens to look like the photo.
  fillEnclosed(grown, w, h)
  return boxBlur(grown, w, h, Math.max(1, Math.round(Math.max(w, h) * 0.004)))
}

/** Set to 1 every low pixel not connected to the border through other low pixels. */
function fillEnclosed(m: Float32Array, w: number, h: number): void {
  const seen = new Uint8Array(w * h)
  const stack: number[] = []
  const push = (i: number) => {
    if (!seen[i] && m[i] < 0.5) {
      seen[i] = 1
      stack.push(i)
    }
  }
  for (let i = 0; i < w; i++) { push(i); push((h - 1) * w + i) }
  for (let j = 0; j < h; j++) { push(j * w); push(j * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w
    if (x > 0) push(i - 1)
    if (x < w - 1) push(i + 1)
    if (i >= w) push(i - w)
    if (i < w * (h - 1)) push(i + w)
  }
  for (let i = 0; i < m.length; i++) if (!seen[i] && m[i] < 0.5) m[i] = 1
}

/**
 * Whether the change mask found the new thing. A very low-contrast addition (a pale sticker on
 * a pale wall) barely differs from the photo; then the whole painted area is kept instead of
 * dropping the addition.
 */
export function changeFound(keep: Float32Array, inside: Uint8Array): boolean {
  let n = 0
  let k = 0
  for (let i = 0; i < keep.length; i++) {
    if (!inside[i]) continue
    n++
    k += keep[i]
  }
  return n > 0 && k / n > 0.04
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let s = 0, n = 0
      for (let k = Math.max(0, i - r); k <= Math.min(w - 1, i + r); k++) { s += src[j * w + k]; n++ }
      tmp[j * w + i] = s / n
    }
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let s = 0, n = 0
      for (let k = Math.max(0, j - r); k <= Math.min(h - 1, j + r); k++) { s += tmp[k * w + i]; n++ }
      out[j * w + i] = s / n
    }
  }
  return out
}

function maxFilter(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let m = 0
      for (let k = Math.max(0, i - r); k <= Math.min(w - 1, i + r); k++) m = Math.max(m, src[j * w + k])
      tmp[j * w + i] = m
    }
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let m = 0
      for (let k = Math.max(0, j - r); k <= Math.min(h - 1, j + r); k++) m = Math.max(m, tmp[k * w + i])
      out[j * w + i] = m
    }
  }
  return out
}

/**
 * A whole zone of the scene (the sky, water, a wall, the background) found from the click:
 * colour-similar pixels connected to the click, plus same-coloured gaps (sky between leaves),
 * kept inside `box` when given. Falls back to the box itself if nothing sensible is found.
 */
export async function regionMask(
  photoUrl: string,
  w: number,
  h: number,
  x: number,
  y: number,
  box?: [number, number, number, number]
): Promise<Float32Array> {
  const img = await loadImage(photoUrl)
  const scale = Math.min(1, 640 / Math.max(w, h))
  const sw = Math.max(8, Math.round(w * scale))
  const sh = Math.max(8, Math.round(h * scale))
  const c = document.createElement('canvas')
  c.width = sw
  c.height = sh
  const ctx = c.getContext('2d')!
  ctx.filter = 'blur(1px)'
  ctx.drawImage(img, 0, 0, sw, sh)
  const d = ctx.getImageData(0, 0, sw, sh).data
  const pad = 0.03
  const [bl, bt, br, bb] = box ? [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad] : [0, 0, 1, 1]
  const inBox = (i: number, j: number) => i >= bl * sw && i <= br * sw && j >= bt * sh && j <= bb * sh
  const dist = (a: number, b: number) => {
    const dr = d[a * 4] - d[b * 4]
    const dg = d[a * 4 + 1] - d[b * 4 + 1]
    const db = d[a * 4 + 2] - d[b * 4 + 2]
    return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11) * 1.7
  }
  const sx = Math.min(sw - 1, Math.max(0, Math.round(x * sw)))
  const sy = Math.min(sh - 1, Math.max(0, Math.round(y * sh)))
  const seed = sy * sw + sx
  const sel = new Uint8Array(sw * sh)
  // Grow from the click while neighbours change gradually (a sky gradient) and stay near the
  // seed colour; edges against trees, buildings and people stop it.
  const queue = [seed]
  sel[seed] = 1
  let sum = [0, 0, 0]
  let n = 0
  while (queue.length) {
    const p = queue.pop()!
    sum = [sum[0] + d[p * 4], sum[1] + d[p * 4 + 1], sum[2] + d[p * 4 + 2]]
    n++
    const i = p % sw
    const j = (p - i) / sw
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di
      const nj = j + dj
      if (ni < 0 || nj < 0 || ni >= sw || nj >= sh || !inBox(ni, nj)) continue
      const q = nj * sw + ni
      if (sel[q] || dist(p, q) > 10 || dist(seed, q) > 70) continue
      sel[q] = 1
      queue.push(q)
    }
  }
  // Same-coloured pixels inside the zone that weren't connected (gaps between branches).
  const mean = sum.map((v) => v / Math.max(1, n))
  for (let j = 0; j < sh; j++) {
    for (let i = 0; i < sw; i++) {
      const q = j * sw + i
      if (sel[q] || !inBox(i, j)) continue
      const dr = d[q * 4] - mean[0]
      const dg = d[q * 4 + 1] - mean[1]
      const db = d[q * 4 + 2] - mean[2]
      if (Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11) * 1.7 < 18) sel[q] = 1
    }
  }
  let small = new Float32Array(sw * sh)
  let count = 0
  for (let q = 0; q < sel.length; q++) {
    small[q] = sel[q]
    count += sel[q]
  }
  if (count < sw * sh * 0.005) {
    // Nothing coherent: use the zone Claude outlined, or a round area at the click.
    if (!box) return areaMask(w, h, x, y, 0.3)
    small = new Float32Array(sw * sh)
    for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) if (inBox(i, j)) small[j * sw + i] = 1
  }
  // Close small holes and smooth the outline, then scale to the working size.
  const closed = featherMask(small, sw, sh, 0.006)
  for (let q = 0; q < closed.length; q++) closed[q] = closed[q] > 0.35 ? 1 : 0
  return resampleMask(closed, sw, sh, w, h)
}

/**
 * Everything except the subjects: the area to repaint for "replace the background". Holes
 * inside a subject (between an arm and the body stays background, but a gap in the hair
 * doesn't) are filled, and the subject is grown by a hair so the new background never eats
 * into its edge.
 */
export function backgroundMask(subject: Float32Array, w: number, h: number): Float32Array {
  const solid = new Float32Array(subject)
  fillSmallHoles(solid, w, h, 0.002)
  const grown = maxFilter(solid, w, h, Math.max(1, Math.round(Math.max(w, h) * 0.003)))
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = grown[i] > 0.5 ? 0 : 1
  return out
}

/** Fill enclosed holes in a mask smaller than `maxFrac` of the frame (specks SAM missed). */
function fillSmallHoles(m: Float32Array, w: number, h: number, maxFrac: number): void {
  const seen = new Uint8Array(w * h)
  const limit = w * h * maxFrac
  for (let s = 0; s < m.length; s++) {
    if (seen[s] || m[s] >= 0.5) continue
    const comp: number[] = []
    let border = false
    const stack = [s]
    seen[s] = 1
    while (stack.length) {
      const i = stack.pop()!
      comp.push(i)
      const x = i % w
      const y = (i - x) / w
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && !seen[j] && m[j] < 0.5) {
          seen[j] = 1
          stack.push(j)
        }
      }
    }
    if (!border && comp.length < limit) for (const i of comp) m[i] = 1
  }
}

/** Fraction of the frame a mask covers. */
export function maskCoverage(m: Float32Array): number {
  let s = 0
  for (let i = 0; i < m.length; i++) s += m[i] > 0.5 ? 1 : 0
  return m.length ? s / m.length : 0
}

/** Grow a mask by roughly `frac` of the long edge (so edges and shadows are included). */
export function growMask(mask: Float32Array, w: number, h: number, frac: number): Float32Array {
  const blurred = featherMask(mask, w, h, frac)
  const out = new Float32Array(mask.length)
  for (let i = 0; i < out.length; i++) out[i] = Math.max(mask[i], Math.min(1, blurred[i] * 4))
  return out
}

export function maskBounds(mask: Float32Array, w: number, h: number, threshold = 0.1): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (mask[j * w + i] > threshold) {
        if (i < x0) x0 = i
        if (i > x1) x1 = i
        if (j < y0) y0 = j
        if (j > y1) y1 = j
      }
    }
  }
  return x1 < 0 ? null : { x0: x0 / w, y0: y0 / h, x1: (x1 + 1) / w, y1: (y1 + 1) / h }
}

export interface PaintCrop {
  /** Crop in normalised photo coordinates. */
  u0: number
  v0: number
  u1: number
  v1: number
  imagePng: string
  maskPng: string
  width: number
  height: number
}

/** A generated patch already on the photo: full-frame transparent image, plus any look change to apply. */
export interface PaintOverlay {
  url: string
  /** Corrections for the patch (see patchLayers), masks at the photo's mask size. */
  layers: PreviewLayer[] | null
}

/**
 * Cut a crop around the area (with context so the image model matches light and perspective),
 * at up to 1536 px, showing the photo as it currently looks: the global look, the local
 * adjustments (masks at mw x mh) and the other generated patches. The new patch then
 * continues earlier work instead of painting over it with the unedited photo.
 */
export async function preparePaintCrop(
  photoUrl: string,
  mask: Float32Array,
  mw: number,
  mh: number,
  global: Adjustments,
  local: PreviewLayer[] = [],
  overlays: PaintOverlay[] = []
): Promise<PaintCrop> {
  const b = maskBounds(mask, mw, mh)
  if (!b) throw new Error('The selected area is empty.')
  const src = await loadImage(photoUrl)
  const sw = src.naturalWidth
  const sh = src.naturalHeight
  // Crop in source pixels: the area plus generous context, at least 30% of the long edge.
  const bw = (b.x1 - b.x0) * sw
  const bh = (b.y1 - b.y0) * sh
  let side = Math.max(bw, bh) * 2.2
  side = Math.max(side, 0.3 * Math.max(sw, sh))
  let cw = Math.min(sw, Math.max(side, bw * 1.3))
  let ch = Math.min(sh, Math.max(side, bh * 1.3))
  // Keep the aspect within 1:3..3:1 for the image model.
  if (cw / ch > 3) ch = Math.min(sh, cw / 3)
  if (ch / cw > 3) cw = Math.min(sw, ch / 3)
  const cx = ((b.x0 + b.x1) / 2) * sw
  const cy = ((b.y0 + b.y1) / 2) * sh
  const sx = Math.max(0, Math.min(sw - cw, cx - cw / 2))
  const sy = Math.max(0, Math.min(sh - ch, cy - ch / 2))

  const scale = Math.min(1, 1536 / Math.max(cw, ch))
  const W = Math.max(256, Math.round((cw * scale) / 16) * 16)
  const H = Math.max(256, Math.round((ch * scale) / 16) * 16)
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, sx, sy, cw, ch, 0, 0, W, H)
  const u0 = sx / sw
  const v0 = sy / sh
  const u1 = (sx + cw) / sw
  const v1 = (sy + ch) / sh
  // Nearest sample of an mw x mh mask at each crop pixel.
  const sampleMask = (m: Float32Array): Float32Array => {
    const out = new Float32Array(W * H)
    for (let j = 0; j < H; j++) {
      const my = Math.min(mh - 1, Math.floor((v0 + ((j + 0.5) / H) * (v1 - v0)) * mh))
      for (let i = 0; i < W; i++) {
        const mx = Math.min(mw - 1, Math.floor((u0 + ((i + 0.5) / W) * (u1 - u0)) * mw))
        out[j * W + i] = m[my * mw + mx]
      }
    }
    return out
  }
  const id = ctx.getImageData(0, 0, W, H)
  renderPreview(id.data, [
    { adjustments: global },
    ...local.map((l) => ({ adjustments: l.adjustments, mask: l.mask ? sampleMask(l.mask) : undefined }))
  ])
  ctx.putImageData(id, 0, 0)
  for (const o of overlays) {
    const img = await loadImage(o.url)
    const oc = document.createElement('canvas')
    oc.width = W
    oc.height = H
    const octx = oc.getContext('2d')!
    octx.imageSmoothingQuality = 'high'
    const iw = img.naturalWidth
    const ih = img.naturalHeight
    octx.drawImage(img, u0 * iw, v0 * ih, (u1 - u0) * iw, (v1 - v0) * ih, 0, 0, W, H)
    if (o.layers) {
      const od = octx.getImageData(0, 0, W, H)
      renderPreview(od.data, o.layers.map((l) => ({ adjustments: l.adjustments, mask: l.mask ? sampleMask(l.mask) : undefined })))
      octx.putImageData(od, 0, 0)
    }
    ctx.drawImage(oc, 0, 0)
  }
  const imagePng = c.toDataURL('image/png')

  // Mask: transparent where the model should paint.
  const m = document.createElement('canvas')
  m.width = W
  m.height = H
  const mctx = m.getContext('2d')!
  const md = mctx.createImageData(W, H)
  for (let j = 0; j < H; j++) {
    const my = Math.min(mh - 1, Math.floor((v0 + ((j + 0.5) / H) * (v1 - v0)) * mh))
    for (let i = 0; i < W; i++) {
      const mx = Math.min(mw - 1, Math.floor((u0 + ((i + 0.5) / W) * (u1 - u0)) * mw))
      const o = (j * W + i) * 4
      md.data[o] = md.data[o + 1] = md.data[o + 2] = 0
      md.data[o + 3] = mask[my * mw + mx] > 0.5 ? 0 : 255
    }
  }
  mctx.putImageData(md, 0, 0)
  return { u0, v0, u1, v1, imagePng, maskPng: m.toDataURL('image/png'), width: W, height: H }
}

/**
 * Make the image AI's crop match the photo it was given, measured outside the area (where the
 * two should be identical): per-channel brightness and contrast drift is undone, and if the
 * photo is grainier than the painted result, matching grain is added. Without this a patch can
 * be a little off in colour or too clean, so the worked-on area stays noticeable.
 */
export async function matchToPhoto(
  crop: PaintCrop,
  painted: HTMLImageElement,
  mask: Float32Array,
  mw: number,
  mh: number,
  changedOnly = false
): Promise<HTMLCanvasElement> {
  const W = crop.width
  const H = crop.height
  const draw = (img: CanvasImageSource, filter = 'none'): Uint8ClampedArray => {
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.filter = filter
    ctx.drawImage(img, 0, 0, W, H)
    return ctx.getImageData(0, 0, W, H).data
  }
  const orig = await loadImage(crop.imagePng)
  const O = draw(orig)
  const Ob = draw(orig, 'blur(1px)')
  const P = draw(painted)
  const Pb = draw(painted, 'blur(1px)')
  // Outside = clearly outside the (grown) area, inside the crop.
  const outside = new Uint8Array(W * H)
  for (let j = 0; j < H; j++) {
    const my = Math.min(mh - 1, Math.floor((crop.v0 + ((j + 0.5) / H) * (crop.v1 - crop.v0)) * mh))
    for (let i = 0; i < W; i++) {
      const mx = Math.min(mw - 1, Math.floor((crop.u0 + ((i + 0.5) / W) * (crop.u1 - crop.u0)) * mw))
      outside[j * W + i] = mask[my * mw + mx] < 0.02 ? 1 : 0
    }
  }
  const stats = (d: Uint8ClampedArray, ch: number) => {
    let n = 0, sum = 0, sq = 0
    for (let i = 0; i < outside.length; i++) {
      if (!outside[i]) continue
      const v = d[i * 4 + ch]
      n++
      sum += v
      sq += v * v
    }
    const mean = n ? sum / n : 0
    return { n, mean, std: n ? Math.sqrt(Math.max(0, sq / n - mean * mean)) : 0 }
  }
  const noise = (d: Uint8ClampedArray, b: Uint8ClampedArray) => {
    let n = 0, sq = 0
    for (let i = 0; i < outside.length; i++) {
      if (!outside[i]) continue
      const o = i * 4
      const hf = (d[o] - b[o] + d[o + 1] - b[o + 1] + d[o + 2] - b[o + 2]) / 3
      n++
      sq += hf * hf
    }
    return n ? Math.sqrt(sq / n) : 0
  }
  const gain = [0, 0, 0]
  const offset = [0, 0, 0]
  let enough = true
  for (let ch = 0; ch < 3; ch++) {
    const so = stats(O, ch)
    const sp = stats(P, ch)
    if (so.n < W * H * 0.05) enough = false
    gain[ch] = sp.std > 1 ? Math.min(1.25, Math.max(0.8, so.std / sp.std)) : 1
    offset[ch] = so.mean - sp.mean * gain[ch]
  }
  const grain = enough ? Math.sqrt(Math.max(0, noise(O, Ob) ** 2 - noise(P, Pb) ** 2)) : 0
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  const id = ctx.createImageData(W, H)
  // Colour-matched painted pixels (no grain) to compare with the photo.
  const matched = new Uint8ClampedArray(W * H * 4)
  for (let i = 0; i < W * H; i++) {
    const o = i * 4
    const a = P[o + 3] / 255
    for (let ch = 0; ch < 3; ch++) {
      const v = enough ? Pb[o + ch] * gain[ch] + offset[ch] : Pb[o + ch]
      matched[o + ch] = v * a + Ob[o + ch] * (1 - a)
    }
  }
  let keep = changedOnly ? changedMask(Ob, matched, W, H) : null
  if (keep) {
    const inside = new Uint8Array(W * H)
    for (let i = 0; i < inside.length; i++) inside[i] = outside[i] ? 0 : 1
    if (!changeFound(keep, inside)) keep = null
  }
  for (let i = 0; i < W * H; i++) {
    const o = i * 4
    // Box-Muller luminance grain.
    const g = grain > 0.3 ? grain * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()) : 0
    // Where the image AI left pixels transparent (or partly), the photo shows through instead
    // of black.
    const a = P[o + 3] / 255
    for (let ch = 0; ch < 3; ch++) {
      const v = enough ? P[o + ch] * gain[ch] + offset[ch] + g : P[o + ch] + g
      id.data[o + ch] = v * a + O[o + ch] * (1 - a)
    }
    // Unchanged pixels are left transparent so the original photo shows through untouched.
    id.data[o + 3] = keep ? Math.round(Math.min(1, keep[i]) * 255) : 255
  }
  ctx.putImageData(id, 0, 0)
  return c
}

/** Place the model's painted crop on a transparent full frame, only inside the (feathered) area. */
export async function compositePaint(
  crop: PaintCrop,
  paintedPng: string,
  mask: Float32Array,
  mw: number,
  mh: number,
  fullW: number,
  fullH: number,
  changedOnly = false,
  /** Never let the soft edge reach outside `mask` (a kept person stays pixel-exact). */
  insideOnly = false
): Promise<string> {
  const painted = await matchToPhoto(crop, await loadImage(paintedPng), mask, mw, mh, changedOnly)
  const px = Math.round(crop.u0 * fullW)
  const py = Math.round(crop.v0 * fullH)
  const pw = Math.max(1, Math.round((crop.u1 - crop.u0) * fullW))
  const ph = Math.max(1, Math.round((crop.v1 - crop.v0) * fullH))
  const patch = document.createElement('canvas')
  patch.width = pw
  patch.height = ph
  const pctx = patch.getContext('2d')!
  pctx.imageSmoothingQuality = 'high'
  pctx.drawImage(painted, 0, 0, pw, ph)
  // Keep the area, fading out into the image AI's version of the surroundings so the patch's
  // light and colour melt into the photo instead of ending at a visible edge.
  const soft = blendMask(mask, mw, mh, 0.01)
  const mc = document.createElement('canvas')
  mc.width = mw
  mc.height = mh
  const mctx = mc.getContext('2d')!
  const md = mctx.createImageData(mw, mh)
  for (let i = 0; i < soft.length; i++) {
    md.data[i * 4 + 3] = Math.round(Math.min(1, soft[i], insideOnly ? mask[i] : 1) * 255)
  }
  mctx.putImageData(md, 0, 0)
  pctx.globalCompositeOperation = 'destination-in'
  pctx.imageSmoothingQuality = 'high'
  pctx.drawImage(mc, crop.u0 * mw, crop.v0 * mh, (crop.u1 - crop.u0) * mw, (crop.v1 - crop.v0) * mh, 0, 0, pw, ph)
  const full = document.createElement('canvas')
  full.width = fullW
  full.height = fullH
  full.getContext('2d')!.drawImage(patch, px, py)
  return full.toDataURL('image/png')
}

/** Slider differences between current values and the ones baked into a patch (null if none). */
export function lookDelta(current: Partial<Adjustments>, baked: Partial<Adjustments> | undefined): Partial<Adjustments> | null {
  const base = baked ?? ZERO_ADJUSTMENTS
  const out: Partial<Adjustments> = {}
  let any = false
  for (const k of Object.keys(ZERO_ADJUSTMENTS) as Array<keyof Adjustments>) {
    const d = (current[k] ?? 0) - (base[k] ?? 0)
    if (Math.abs(d) > 1e-6) {
      out[k] = d
      any = true
    }
  }
  return any ? out : null
}

/**
 * Corrections for a generated patch so it follows edits made after it was painted: the
 * whole-photo look change, plus every enabled local pin's change since painting (a pin the
 * patch never saw counts in full). Patches sit above the adjusted photo, so without this a
 * local edit over a patch would have no effect there. Masks come from `featherFor` (W x H).
 */
export function patchLayers(
  points: PointEdit[],
  patch: PointEdit,
  look: Adjustments,
  featherFor: (p: PointEdit) => Float32Array | undefined
): PreviewLayer[] | null {
  const out: PreviewLayer[] = []
  const g = lookDelta(look, patch.gen?.baked)
  if (g) out.push({ adjustments: g })
  for (const p of points) {
    if (!p.enabled || p.scope !== 'local') continue
    const d = lookDelta(p.adjustments, patch.gen?.bakedLocal?.[p.id] ?? {})
    if (!d) continue
    const mask = featherFor(p)
    if (mask) out.push({ adjustments: d, mask })
  }
  return out.length ? out : null
}

/** Apply patch corrections (masks at mw x mh) to a transparent patch image (alpha kept), at w x h. */
export async function adjustGenImage(url: string, layers: PreviewLayer[], w: number, h: number, mw: number, mh: number): Promise<string> {
  const img = await loadImage(url)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  const id = ctx.getImageData(0, 0, w, h)
  renderPreview(
    id.data,
    layers.map((l) => ({ adjustments: l.adjustments, mask: l.mask && (w !== mw || h !== mh) ? resampleMask(l.mask, mw, mh, w, h) : l.mask }))
  )
  ctx.putImageData(id, 0, 0)
  return c.toDataURL('image/png')
}
