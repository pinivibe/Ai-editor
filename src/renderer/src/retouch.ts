// One-click retouching without the image AI: heal a spot from matching skin nearby, and masks
// for smoothing skin, brightening eyes and whitening teeth. Each makes an ordinary pin, so it
// can be hidden, adjusted, undone or removed like any other edit.

import { ZERO_ADJUSTMENTS, type Adjustments } from '@shared/types'

export type RetouchTool = 'heal' | 'skin' | 'eyes' | 'teeth'

export const RETOUCH_LABEL: Record<RetouchTool, string> = {
  heal: 'Heal spot',
  skin: 'Smooth skin',
  eyes: 'Brighten eyes',
  teeth: 'Whiten teeth'
}

/** Slider values each tool sets on its pin (you can change them afterwards). */
export const RETOUCH_PRESET: Record<'eyes' | 'teeth', Partial<Adjustments>> = {
  eyes: { exposure: 0.35, clarity: 15, saturation: 8 },
  teeth: { exposure: 0.25, saturation: -45, temperature: -8 }
}

export const RETOUCH_NOTE: Record<RetouchTool, string> = {
  heal: 'Healed the spot with matching skin from right next to it. Remove this edit to bring the spot back.',
  skin: 'Smoothed the skin and kept its fine grain, so it doesn’t look plastic. Eyes, hair, lips and clothes are left alone. Remove this edit to undo it.',
  eyes: 'Brightened the eye and gave it a little more clarity. Drag the sliders to taste.',
  teeth: 'Whitened the teeth (brighter, less yellow) without touching the lips. Drag the sliders to taste.'
}

/** The photo to retouch from: the original with earlier retouches on it, at the preview's size. */
export type RetouchSource = HTMLCanvasElement

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** A soft-edged disc, radius as a fraction of the long edge. */
export function discMask(w: number, h: number, x: number, y: number, rFrac: number): Float32Array {
  const out = new Float32Array(w * h)
  const r = Math.max(1, rFrac * Math.max(w, h))
  const cx = x * w
  const cy = y * h
  const j0 = Math.max(0, Math.floor(cy - r - 1))
  const j1 = Math.min(h - 1, Math.ceil(cy + r + 1))
  const i0 = Math.max(0, Math.floor(cx - r - 1))
  const i1 = Math.min(w - 1, Math.ceil(cx + r + 1))
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(i + 0.5 - cx, j + 0.5 - cy) / r
      out[j * w + i] = 1 - smooth(d, 0.75, 1)
    }
  return out
}

/** How much each pixel looks like skin (0-1), from its colour (YCbCr skin range). */
export function skinWeight(px: Uint8ClampedArray, n: number): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]
    const g = px[i * 4 + 1]
    const b = px[i * 4 + 2]
    const y = 0.299 * r + 0.587 * g + 0.114 * b
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b
    const wCb = smooth(cb, 70, 80) * (1 - smooth(cb, 124, 134))
    const wCr = smooth(cr, 128, 138) * (1 - smooth(cr, 170, 182))
    out[i] = wCb * wCr * smooth(y, 25, 50)
  }
  return out
}

/** How much each pixel looks like teeth: light and fairly neutral (lips and gums are saturated). */
export function teethWeight(px: Uint8ClampedArray, n: number): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const r = px[i * 4]
    const g = px[i * 4 + 1]
    const b = px[i * 4 + 2]
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const sat = mx ? (mx - mn) / mx : 0
    const l = 0.299 * r + 0.587 * g + 0.114 * b
    // Red-dominant pixels (lips, gums) are left out even when light.
    const red = r > g * 1.25 && r > b * 1.25 ? 0 : 1
    out[i] = smooth(l, 70, 120) * (1 - smooth(sat, 0.3, 0.5)) * red
  }
  return out
}

export function multiplyMasks(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] * b[i]
  return out
}

export function maskSum(m: Float32Array): number {
  let s = 0
  for (let i = 0; i < m.length; i++) s += m[i]
  return s
}

/**
 * Pick where to copy from to heal a round spot at (cx, cy) radius r in `img` (w x h RGBA): the
 * nearby spot whose surroundings best match the target's surroundings. Returns the source
 * centre, or null if there's no room.
 */
export function pickHealSource(px: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, r: number): { sx: number; sy: number } | null {
  const ring: Array<[number, number]> = []
  const step = Math.max(1, Math.round(r / 6))
  for (let dy = -1.6 * r; dy <= 1.6 * r; dy += step)
    for (let dx = -1.6 * r; dx <= 1.6 * r; dx += step) {
      const d = Math.hypot(dx, dy)
      // Only samples around the target that are inside the photo (a spot near the edge).
      const tx = Math.round(cx + dx)
      const ty = Math.round(cy + dy)
      if (d >= 1.1 * r && d <= 1.6 * r && tx >= 0 && ty >= 0 && tx < w && ty < h) ring.push([dx, dy])
    }
  if (ring.length < 4) return null
  const at = (x: number, y: number, c: number) => px[(Math.round(y) * w + Math.round(x)) * 4 + c]
  const inside = (x: number, y: number) => x - 1.7 * r >= 0 && y - 1.7 * r >= 0 && x + 1.7 * r < w && y + 1.7 * r < h
  let best: { sx: number; sy: number; cost: number } | null = null
  for (const dist of [2.2, 3, 4]) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2
      const sx = cx + Math.cos(a) * dist * r
      const sy = cy + Math.sin(a) * dist * r
      if (!inside(sx, sy)) continue
      // Compare texture, not brightness: the colour shift is corrected afterwards.
      let mt = [0, 0, 0]
      let ms = [0, 0, 0]
      for (const [dx, dy] of ring)
        for (let c = 0; c < 3; c++) {
          mt[c] += at(cx + dx, cy + dy, c)
          ms[c] += at(sx + dx, sy + dy, c)
        }
      mt = mt.map((v) => v / ring.length)
      ms = ms.map((v) => v / ring.length)
      let cost = 0
      for (const [dx, dy] of ring)
        for (let c = 0; c < 3; c++) {
          const d = at(cx + dx, cy + dy, c) - mt[c] - (at(sx + dx, sy + dy, c) - ms[c])
          cost += d * d
        }
      // A small penalty for distance and for a big brightness difference.
      cost = cost / ring.length + 2 * dist + 0.5 * Math.abs(mt[0] + mt[1] + mt[2] - ms[0] - ms[1] - ms[2])
      if (!best || cost < best.cost) best = { sx, sy, cost }
    }
    if (best) break
  }
  return best ? { sx: best.sx, sy: best.sy } : null
}

/**
 * Heal a round spot: copy a matching patch from nearby, shift its colour to the target's
 * surroundings and blend it in with a soft edge. Returns a full-frame transparent PNG at
 * fullW x fullH (the photo's own size), like an AI patch, or null if there's no room.
 */
export async function healSpot(img: RetouchSource, x: number, y: number, rFrac: number, fullW: number, fullH: number): Promise<string | null> {
  const iw = img.width
  const ih = img.height
  const r = Math.max(2, rFrac * Math.max(iw, ih))
  const cx = x * iw
  const cy = y * ih
  // Work on a window around the spot (sources are at most 4 radii away).
  const m = Math.ceil(6 * r)
  const x0 = Math.max(0, Math.floor(cx - m))
  const y0 = Math.max(0, Math.floor(cy - m))
  const x1 = Math.min(iw, Math.ceil(cx + m))
  const y1 = Math.min(ih, Math.ceil(cy + m))
  const w = x1 - x0
  const h = y1 - y0
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, x0, y0, w, h, 0, 0, w, h)
  const src = ctx.getImageData(0, 0, w, h).data
  const lx = cx - x0
  const ly = cy - y0
  const pick = pickHealSource(src, w, h, lx, ly, r)
  if (!pick) return null
  const { sx, sy } = pick
  // Colour shift: the mean of the ring around the target minus the ring around the source.
  const shift = [0, 0, 0]
  let n = 0
  for (let dy = -1.5 * r; dy <= 1.5 * r; dy++)
    for (let dx = -1.5 * r; dx <= 1.5 * r; dx++) {
      const d = Math.hypot(dx, dy)
      if (d < 1.1 * r || d > 1.5 * r) continue
      const ty = Math.round(ly + dy)
      const tx = Math.round(lx + dx)
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue
      const t = (ty * w + tx) * 4
      const s = (Math.round(sy + dy) * w + Math.round(sx + dx)) * 4
      for (let k = 0; k < 3; k++) shift[k] += src[t + k] - src[s + k]
      n++
    }
  for (let k = 0; k < 3; k++) shift[k] /= Math.max(1, n)
  // The patch: full strength inside the spot, fading out to 1.4 radii.
  const R = Math.ceil(1.45 * r)
  const pw = 2 * R + 1
  const patch = new ImageData(pw, pw)
  for (let j = 0; j < pw; j++)
    for (let i = 0; i < pw; i++) {
      const dx = i - R
      const dy = j - R
      const d = Math.hypot(dx, dy) / r
      const alpha = 1 - smooth(d, 1, 1.4)
      if (alpha <= 0) continue
      const tx = Math.round(lx + dx)
      const ty = Math.round(ly + dy)
      const qx = Math.round(sx + dx)
      const qy = Math.round(sy + dy)
      if (tx < 0 || ty < 0 || tx >= w || ty >= h || qx < 0 || qy < 0 || qx >= w || qy >= h) continue
      const s = (qy * w + qx) * 4
      const o = (j * pw + i) * 4
      for (let k = 0; k < 3; k++) patch.data[o + k] = src[s + k] + shift[k]
      patch.data[o + 3] = Math.round(alpha * 255)
    }
  const pc = document.createElement('canvas')
  pc.width = pw
  pc.height = pw
  pc.getContext('2d')!.putImageData(patch, 0, 0)
  // Place it on a full-size transparent frame, scaled to the photo's real size.
  const full = document.createElement('canvas')
  full.width = fullW
  full.height = fullH
  const fctx = full.getContext('2d')!
  fctx.imageSmoothingQuality = 'high'
  const kx = fullW / iw
  const ky = fullH / ih
  fctx.drawImage(pc, (x0 + lx - R) * kx, (y0 + ly - R) * ky, pw * kx, pw * ky)
  return full.toDataURL('image/png')
}

/** Box blur of one channel plane, radius r (run three times for a near-Gaussian blur). */
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  const n = 2 * r + 1
  for (let j = 0; j < h; j++) {
    const row = j * w
    let s = 0
    for (let k = -r; k <= r; k++) s += src[row + Math.min(w - 1, Math.max(0, k))]
    for (let i = 0; i < w; i++) {
      tmp[row + i] = s / n
      s += src[row + Math.min(w - 1, i + r + 1)] - src[row + Math.max(0, i - r)]
    }
  }
  for (let i = 0; i < w; i++) {
    let s = 0
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + i]
    for (let j = 0; j < h; j++) {
      out[j * w + i] = s / n
      s += tmp[Math.min(h - 1, j + r + 1) * w + i] - tmp[Math.max(0, j - r) * w + i]
    }
  }
  return out
}

/**
 * Smooth skin like a retoucher's frequency separation: blotches and small bumps are evened
 * out, real edges (eyes, lips, hairline) are kept, and some fine grain is put back so skin
 * still looks like skin. Only where `mask` (mw x mh, skin weights) says so. Returns a
 * full-frame transparent PNG at fullW x fullH, or null if the mask is empty.
 */
export async function smoothSkin(img: RetouchSource, mask: Float32Array, mw: number, mh: number, fullW: number, fullH: number): Promise<string | null> {
  let mx0 = mw
  let my0 = mh
  let mx1 = -1
  let my1 = -1
  for (let j = 0; j < mh; j++)
    for (let i = 0; i < mw; i++)
      if (mask[j * mw + i] > 0.02) {
        if (i < mx0) mx0 = i
        if (i > mx1) mx1 = i
        if (j < my0) my0 = j
        if (j > my1) my1 = j
      }
  if (mx1 < 0) return null
  const iw = img.width
  const ih = img.height
  // Work at the photo's resolution, but no more than about 2400 px across the area.
  const bx0 = (mx0 / mw) * iw
  const by0 = (my0 / mh) * ih
  const bw = ((mx1 + 1 - mx0) / mw) * iw
  const bh = ((my1 + 1 - my0) / mh) * ih
  const scale = Math.min(1, 2400 / Math.max(bw, bh))
  const w = Math.max(1, Math.round(bw * scale))
  const h = Math.max(1, Math.round(bh * scale))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, bx0, by0, bw, bh, 0, 0, w, h)
  const id = ctx.getImageData(0, 0, w, h)
  const d = id.data
  const n = w * h
  // Blur size from the face size: about 1.2% of the skin area's long edge.
  const r = Math.max(1, Math.round(Math.max(w, h) * 0.006))
  const out = new Uint8ClampedArray(n * 4)
  const planes = [0, 1, 2].map((ch) => {
    const p = new Float32Array(n)
    for (let i = 0; i < n; i++) p[i] = d[i * 4 + ch]
    return p
  })
  const low = planes.map((p) => boxBlur(boxBlur(boxBlur(p, w, h, r), w, h, r), w, h, r))
  const fine = planes.map((p) => boxBlur(p, w, h, 1))
  for (let i = 0; i < n; i++) {
    // Big differences from the blur are edges (eye, lip, nostril): keep those.
    const diff = Math.abs(planes[0][i] - low[0][i]) + Math.abs(planes[1][i] - low[1][i]) + Math.abs(planes[2][i] - low[2][i])
    const keep = smooth(diff, 24, 60)
    for (let ch = 0; ch < 3; ch++) {
      const grain = planes[ch][i] - fine[ch][i]
      const smoothV = low[ch][i] + 0.6 * grain
      out[i * 4 + ch] = planes[ch][i] + (smoothV - planes[ch][i]) * 0.85 * (1 - keep)
    }
    // Opacity from the skin mask (nearest sample at the mask's size).
    const x = Math.min(mw - 1, Math.floor(mx0 + ((i % w) + 0.5) / w * (mx1 + 1 - mx0)))
    const y = Math.min(mh - 1, Math.floor(my0 + (Math.floor(i / w) + 0.5) / h * (my1 + 1 - my0)))
    out[i * 4 + 3] = Math.round(Math.min(1, mask[y * mw + x]) * 255)
  }
  const pc = document.createElement('canvas')
  pc.width = w
  pc.height = h
  pc.getContext('2d')!.putImageData(new ImageData(out, w, h), 0, 0)
  const full = document.createElement('canvas')
  full.width = fullW
  full.height = fullH
  const fctx = full.getContext('2d')!
  fctx.imageSmoothingQuality = 'high'
  fctx.drawImage(pc, (bx0 / iw) * fullW, (by0 / ih) * fullH, (bw / iw) * fullW, (bh / ih) * fullH)
  return full.toDataURL('image/png')
}

export const HEAL_BAKED: Adjustments = { ...ZERO_ADJUSTMENTS }
