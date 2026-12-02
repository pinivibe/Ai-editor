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
  eyes: { exposure: 0.25, clarity: 10, saturation: 5 },
  teeth: { exposure: 0.2, saturation: -35, temperature: -6 }
}

export const RETOUCH_NOTE: Record<RetouchTool, string> = {
  heal: 'Healed the spot with matching skin from right next to it. Remove this edit to bring the spot back.',
  skin: 'Smoothed the skin and kept its fine grain, so it doesn’t look plastic. Eyes, hair, lips and clothes are left alone. Remove this edit to undo it.',
  eyes: 'Brightened just the iris and the white of the eye, with a little more clarity. Lids, lashes and skin are left alone. Drag the sliders to taste.',
  teeth: 'Whitened just the teeth (brighter, less yellow). Lips, gums and skin are left alone. Drag the sliders to taste.'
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

/** Soft-edge window of a disc at (x, y) 0..1, radius rFrac of the long edge, clipped to the photo. */
function discWindow(w: number, h: number, x: number, y: number, rFrac: number) {
  const r = Math.max(2, rFrac * Math.max(w, h))
  const cx = x * w
  const cy = y * h
  const x0 = Math.max(0, Math.floor(cx - r))
  const y0 = Math.max(0, Math.floor(cy - r))
  const x1 = Math.min(w, Math.ceil(cx + r) + 1)
  const y1 = Math.min(h, Math.ceil(cy + r) + 1)
  return { r, cx, cy, x0, y0, x1, y1 }
}

/** The widest gap (px) to join across: the dark line between two teeth, the rim of an iris. */
const gapPx = (w: number, h: number) => Math.max(1, Math.round(Math.max(w, h) / 1024))

/** Median of a list (0 if empty). */
function median(v: number[]): number {
  if (!v.length) return 0
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/**
 * The skin around a feature, from a ring just outside the brush: its brightness and its colour
 * as chromaticity (r and g share of r+g+b, which stays the same in shade).
 */
function skinAround(px: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, r: number) {
  const ls: number[] = []
  const rs: number[] = []
  const gs: number[] = []
  const step = Math.max(1, Math.round(r / 24))
  for (let dy = -1.6 * r; dy <= 1.6 * r; dy += step)
    for (let dx = -1.6 * r; dx <= 1.6 * r; dx += step) {
      const d = Math.hypot(dx, dy)
      if (d < 1.1 * r || d > 1.6 * r) continue
      const i = Math.round(cx + dx)
      const j = Math.round(cy + dy)
      if (i < 0 || j < 0 || i >= w || j >= h) continue
      const o = (j * w + i) * 4
      const sum = px[o] + px[o + 1] + px[o + 2]
      if (sum < 30) continue
      ls.push(0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2])
      rs.push(px[o] / sum)
      gs.push(px[o + 1] / sum)
    }
  return { l: Math.max(30, median(ls)), r: median(rs) || 0.42, g: median(gs) || 0.32 }
}

/** Grow a 0/1 dilation of `ok` by `g` pixels (square), for bridging thin gaps. */
function dilate(ok: Uint8Array, w: number, h: number, g: number): Uint8Array {
  if (g <= 0) return ok
  const tmp = new Uint8Array(w * h)
  const out = new Uint8Array(w * h)
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let v = 0
      for (let k = Math.max(0, i - g); k <= Math.min(w - 1, i + g) && !v; k++) v = ok[j * w + k]
      tmp[j * w + i] = v
    }
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      let v = 0
      for (let k = Math.max(0, j - g); k <= Math.min(h - 1, j + g) && !v; k++) v = tmp[k * w + i]
      out[j * w + i] = v
    }
  return out
}

/**
 * Keep only the part of `score` (w x h, 0..1) that is connected to the clicked point: pixels
 * above `thr`, joined across gaps up to `bridge` px (between teeth, around the pupil). Returns
 * null when nothing near the click qualifies. Everything not connected (a highlight on the
 * cheek, a light patch of skin) is dropped, so the edit can't splatter across the face.
 */
function connectedToClick(score: Float32Array, w: number, h: number, lx: number, ly: number, seedR: number, thr: number, bridge: number): Float32Array | null {
  const n = w * h
  const ok = new Uint8Array(n)
  for (let i = 0; i < n; i++) ok[i] = score[i] > thr ? 1 : 0
  // The seed: the qualifying pixel nearest the click, within seedR.
  let seed = -1
  let bestD = Infinity
  const r = Math.ceil(seedR)
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const i = Math.round(lx + dx)
      const j = Math.round(ly + dy)
      if (i < 0 || j < 0 || i >= w || j >= h || !ok[j * w + i]) continue
      const d = Math.hypot(dx, dy)
      if (d <= seedR && d < bestD) {
        bestD = d
        seed = j * w + i
      }
    }
  if (seed < 0) return null
  const join = dilate(ok, w, h, bridge)
  const seen = new Uint8Array(n)
  const stack = [seed]
  seen[seed] = 1
  while (stack.length) {
    const p = stack.pop()!
    const i = p % w
    const j = (p - i) / w
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const a = i + di
        const b = j + dj
        if (a < 0 || b < 0 || a >= w || b >= h) continue
        const q = b * w + a
        if (!seen[q] && join[q]) {
          seen[q] = 1
          stack.push(q)
        }
      }
  }
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) if (seen[i] && ok[i]) out[i] = Math.min(1, score[i])
  return out
}

/** A light blur (radius r px, two box passes) so the mask's edge is soft but stays put. */
function soften(m: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return m
  const pass = (src: Float32Array, horiz: boolean) => {
    const out = new Float32Array(w * h)
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let s = 0
        let c = 0
        for (let k = -r; k <= r; k++) {
          const a = horiz ? i + k : i
          const b = horiz ? j : j + k
          if (a < 0 || b < 0 || a >= w || b >= h) continue
          s += src[b * w + a]
          c++
        }
        out[j * w + i] = s / c
      }
    return out
  }
  const b = pass(pass(m, true), false)
  // Keep full strength in the middle; only the edge gets soft.
  for (let i = 0; i < b.length; i++) b[i] = Math.min(1, Math.max(b[i], m[i] * 0.9) * 1.15)
  return b
}

/** Crop the RGBA pixels of a window. */
function crop(px: Uint8ClampedArray, w: number, x0: number, y0: number, x1: number, y1: number): Uint8ClampedArray {
  const cw = x1 - x0
  const out = new Uint8ClampedArray(cw * (y1 - y0) * 4)
  for (let j = y0; j < y1; j++) out.set(px.subarray((j * w + x0) * 4, (j * w + x1) * 4), (j - y0) * cw * 4)
  return out
}

/** Put a window's mask into a full-frame mask, limited to the soft-edged brush disc. */
function place(local: Float32Array, w: number, h: number, win: ReturnType<typeof discWindow>): Float32Array {
  const out = new Float32Array(w * h)
  const cw = win.x1 - win.x0
  for (let j = win.y0; j < win.y1; j++)
    for (let i = win.x0; i < win.x1; i++) {
      const d = Math.hypot(i + 0.5 - win.cx, j + 0.5 - win.cy) / win.r
      out[j * w + i] = local[(j - win.y0) * cw + (i - win.x0)] * (1 - smooth(d, 0.85, 1))
    }
  return out
}

/** Shrink a 0/1 mask by `g` pixels (square). */
function erode(ok: Uint8Array, w: number, h: number, g: number): Uint8Array {
  const inv = new Uint8Array(w * h)
  for (let i = 0; i < inv.length; i++) inv[i] = ok[i] ? 0 : 1
  const grown = dilate(inv, w, h, g)
  for (let i = 0; i < inv.length; i++) inv[i] = grown[i] ? 0 : 1
  return inv
}

/** Pixels of `ok` reachable from `seeds` (8-connected). */
function flood(ok: Uint8Array, w: number, h: number, seeds: number[]): Uint8Array {
  const seen = new Uint8Array(w * h)
  const stack: number[] = []
  for (const s of seeds) if (ok[s] && !seen[s]) { seen[s] = 1; stack.push(s) }
  while (stack.length) {
    const p = stack.pop()!
    const i = p % w
    const j = (p - i) / w
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const a = i + di
        const b = j + dj
        if (a < 0 || b < 0 || a >= w || b >= h) continue
        const q = b * w + a
        if (!seen[q] && ok[q]) { seen[q] = 1; stack.push(q) }
      }
  }
  return seen
}

/**
 * The eye under a click: the iris and the white of the eye, and nothing of the lids, lashes,
 * brows or skin. The skin around the eye is sampled just outside the brush. The iris is the
 * round blob at the click that is darker than the skin or a different colour (thin lash lines
 * are cut off it); the white is what's neutral, or less red than the skin, inside the eye's
 * opening around that iris (about three irises wide, one high) and joined to it. `px` is the
 * W x H RGBA photo; (x, y) and rFrac are as for discMask. Null if the click isn't on an eye.
 */
export function eyeMask(px: Uint8ClampedArray, W: number, H: number, x: number, y: number, rFrac: number): Float32Array | null {
  const win = discWindow(W, H, x, y, rFrac)
  const skin = skinAround(px, W, H, win.cx, win.cy, win.r)
  const w = win.x1 - win.x0
  const h = win.y1 - win.y0
  const n = w * h
  const p = crop(px, W, win.x0, win.y0, win.x1, win.y1)
  const irisS = new Float32Array(n)
  const whiteS = new Float32Array(n)
  const lum = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const R = p[i * 4]
    const G = p[i * 4 + 1]
    const B = p[i * 4 + 2]
    const sum = R + G + B
    const l = 0.299 * R + 0.587 * G + 0.114 * B
    lum[i] = l
    const rs = sum > 20 ? R / sum : skin.r
    const dc = sum > 20 ? Math.hypot(rs - skin.r, G / sum - skin.g) : 0
    // The iris: much darker than the skin (brown), or a different colour (blue, green, grey).
    // (A light, neutral pixel is the white, not a colourful iris.)
    const mxc = Math.max(R, G, B)
    const sat = mxc ? (mxc - Math.min(R, G, B)) / mxc : 0
    const whiteLike = (1 - smooth(sat, 0.08, 0.16)) * smooth(l, 0.55 * skin.l, 0.75 * skin.l)
    irisS[i] = Math.max(smooth(dc, 0.04, 0.08) * (1 - whiteLike), 1 - smooth(l, 0.45 * skin.l, 0.65 * skin.l))
    // The white: neutral or at least clearly less red than the skin, and not in shadow.
    whiteS[i] = Math.max(smooth(dc, 0.04, 0.07), smooth(skin.r - rs, 0.004, 0.018)) * smooth(l, 0.5 * skin.l, 0.7 * skin.l)
  }
  // The iris blob at the click, with thin lash lines and lid creases opened away. The opening
  // starts large and shrinks until the iris survives it (a small iris in a big brush).
  const dark = new Uint8Array(n)
  for (let i = 0; i < n; i++) dark[i] = irisS[i] > 0.4 ? 1 : 0
  const lx = win.cx - win.x0
  const ly = win.cy - win.y0
  const sr = Math.ceil(win.r * 0.5)
  let opened: Uint8Array = dark
  let seed = -1
  for (let k = Math.max(1, Math.round(win.r * 0.1)); k >= 1 && seed < 0; k = k > 1 ? Math.max(1, Math.floor(k / 2)) : 0) {
    opened = dilate(erode(dark, w, h, k), w, h, k)
    for (let i = 0; i < n; i++) opened[i] &= dark[i]
    let best = Infinity
    for (let dy = -sr; dy <= sr; dy++)
      for (let dx = -sr; dx <= sr; dx++) {
        const i = Math.round(lx + dx)
        const j = Math.round(ly + dy)
        const d = Math.hypot(dx, dy)
        if (i >= 0 && j >= 0 && i < w && j < h && opened[j * w + i] && d <= sr && d < best) {
          best = d
          seed = j * w + i
        }
      }
  }
  if (seed < 0) return null
  const iris = flood(opened, w, h, [seed])
  let area = 0
  let mx = 0
  let my = 0
  for (let i = 0; i < n; i++)
    if (iris[i]) {
      area++
      mx += i % w
      my += Math.floor(i / w)
    }
  mx /= area
  my /= area
  const ir = Math.min(win.r * 0.7, Math.sqrt(area / Math.PI))
  if (ir < 1) return null
  // The eye's opening around the iris; the white must be joined to the iris inside it.
  const ax = 2.7 * ir
  const ay = 0.9 * ir
  const open = new Uint8Array(n)
  const irisPx: number[] = []
  for (let i = 0; i < n; i++) {
    const e = ((i % w) - mx) ** 2 / (ax * ax) + (Math.floor(i / w) - my) ** 2 / (ay * ay)
    if (iris[i]) irisPx.push(i)
    // Dark pixels (the iris's rim) can join the white to the iris but get no edit themselves.
    open[i] = e <= 1 && (iris[i] || dark[i] || whiteS[i] > 0.35) ? 1 : 0
  }
  // Joined across a pixel or two of soft rim, but only inside the opening.
  const join = dilate(open, w, h, gapPx(W, H))
  for (let i = 0; i < n; i++) {
    const e = ((i % w) - mx) ** 2 / (ax * ax) + (Math.floor(i / w) - my) ** 2 / (ay * ay)
    if (e > 1) join[i] = 0
  }
  const eye = flood(join, w, h, irisPx)
  for (let i = 0; i < n; i++) eye[i] &= open[i]
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (!eye[i]) continue
    // The pupil is nearly black: leave it mostly as it is.
    const pupil = 0.35 + 0.65 * smooth(lum[i], 0.1 * skin.l, 0.25 * skin.l)
    // The white fades out towards the edge of the opening, so nothing of the lid edge shows.
    const e = ((i % w) - mx) ** 2 / (ax * ax) + (Math.floor(i / w) - my) ** 2 / (ay * ay)
    out[i] = Math.min(1, iris[i] ? Math.max(irisS[i], 0.6) * pupil : whiteS[i] * (1 - smooth(e, 0.6, 1)))
  }
  return place(soften(out, w, h, Math.max(1, Math.round(win.r * 0.03))), W, H, win)
}

/**
 * The teeth under a click, and nothing else: teeth are less red than the skin around the mouth
 * (and far less than lips and gums), not deeply shadowed, and not strongly coloured. Teeth
 * separated by thin gaps are joined, but light skin, highlights and anything else that isn't
 * connected to the clicked teeth are left out. Null if there are no teeth at the click.
 */
export function teethMask(px: Uint8ClampedArray, W: number, H: number, x: number, y: number, rFrac: number): Float32Array | null {
  const win = discWindow(W, H, x, y, rFrac)
  const skin = skinAround(px, W, H, win.cx, win.cy, win.r)
  // How red the skin is (r share minus g share); teeth sit well under it.
  const skinRed = skin.r - skin.g
  const mid = Math.max(0.025, skinRed * 0.6)
  const band = Math.max(0.012, skinRed * 0.2)
  const w = win.x1 - win.x0
  const h = win.y1 - win.y0
  const p = crop(px, W, win.x0, win.y0, win.x1, win.y1)
  const score = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const R = p[i * 4]
    const G = p[i * 4 + 1]
    const B = p[i * 4 + 2]
    const sum = R + G + B
    if (sum < 20) continue
    const mx = Math.max(R, G, B)
    const sat = mx ? (mx - Math.min(R, G, B)) / mx : 0
    const l = 0.299 * R + 0.587 * G + 0.114 * B
    const red = R / sum - G / sum
    score[i] = (1 - smooth(red, mid - band, mid + band)) * smooth(l, 0.4 * skin.l, 0.6 * skin.l) * (1 - smooth(sat, 0.35, 0.5))
  }
  const lx = win.cx - win.x0
  const ly = win.cy - win.y0
  const kept = connectedToClick(score, w, h, lx, ly, win.r * 0.35, 0.35, gapPx(W, H))
  if (!kept) return null
  return place(soften(kept, w, h, Math.max(1, Math.round(win.r * 0.025))), W, H, win)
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
