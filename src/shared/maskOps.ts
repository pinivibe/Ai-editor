// Selection (mask) operations. Pure functions on 0..1 Float32 masks, so they run anywhere and
// can be tested without a browser.
//
// The segmentation model works on a coarse 256 x 256 grid, so its raw selections have blocky,
// stair-stepped edges once scaled up to the photo. refineEdges snaps the edge to the real edge
// in the photo (an edge-aware "guided filter"), which keeps soft edges where the photo is soft
// (hair, fur, out-of-focus edges) and crisp ones where it's crisp.

/** Mean over a (2r+1) square window, clamped at the borders. O(n) with running sums. */
export function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  if (r < 1) {
    out.set(src)
    return out
  }
  for (let y = 0; y < h; y++) {
    const row = y * w
    let s = 0
    let n = 0
    for (let x = 0; x <= Math.min(w - 1, r); x++) {
      s += src[row + x]
      n++
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s / n
      const add = x + r + 1
      const del = x - r
      if (add < w) {
        s += src[row + add]
        n++
      }
      if (del >= 0) {
        s -= src[row + del]
        n--
      }
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0
    let n = 0
    for (let y = 0; y <= Math.min(h - 1, r); y++) {
      s += tmp[y * w + x]
      n++
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n
      const add = y + r + 1
      const del = y - r
      if (add < h) {
        s += tmp[add * w + x]
        n++
      }
      if (del >= 0) {
        s -= tmp[del * w + x]
        n--
      }
    }
  }
  return out
}

/**
 * Colour guided filter (He et al.): smooths `p` while following the edges of the RGBA image.
 * `eps` controls how strong an edge must be to be followed (smaller = follows finer edges).
 */
export function guidedFilter(p: Float32Array, rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = w * h
  const R = new Float32Array(n)
  const G = new Float32Array(n)
  const B = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    R[i] = rgba[i * 4] / 255
    G[i] = rgba[i * 4 + 1] / 255
    B[i] = rgba[i * 4 + 2] / 255
  }
  const mul = (a: Float32Array, b: Float32Array) => {
    const o = new Float32Array(n)
    for (let i = 0; i < n; i++) o[i] = a[i] * b[i]
    return o
  }
  const mR = boxMean(R, w, h, r)
  const mG = boxMean(G, w, h, r)
  const mB = boxMean(B, w, h, r)
  const mP = boxMean(p, w, h, r)
  const mRP = boxMean(mul(R, p), w, h, r)
  const mGP = boxMean(mul(G, p), w, h, r)
  const mBP = boxMean(mul(B, p), w, h, r)
  const vRR = boxMean(mul(R, R), w, h, r)
  const vRG = boxMean(mul(R, G), w, h, r)
  const vRB = boxMean(mul(R, B), w, h, r)
  const vGG = boxMean(mul(G, G), w, h, r)
  const vGB = boxMean(mul(G, B), w, h, r)
  const vBB = boxMean(mul(B, B), w, h, r)
  const aR = new Float32Array(n)
  const aG = new Float32Array(n)
  const aB = new Float32Array(n)
  const bb = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const cR = mRP[i] - mR[i] * mP[i]
    const cG = mGP[i] - mG[i] * mP[i]
    const cB = mBP[i] - mB[i] * mP[i]
    // Covariance of the colour in the window, plus eps on the diagonal.
    const rr = vRR[i] - mR[i] * mR[i] + eps
    const rg = vRG[i] - mR[i] * mG[i]
    const rb = vRB[i] - mR[i] * mB[i]
    const gg = vGG[i] - mG[i] * mG[i] + eps
    const gb = vGB[i] - mG[i] * mB[i]
    const b2 = vBB[i] - mB[i] * mB[i] + eps
    // Inverse of the symmetric 3x3 matrix.
    const i00 = gg * b2 - gb * gb
    const i01 = gb * rb - rg * b2
    const i02 = rg * gb - gg * rb
    const i11 = rr * b2 - rb * rb
    const i12 = rb * rg - rr * gb
    const i22 = rr * gg - rg * rg
    const det = rr * i00 + rg * i01 + rb * i02
    if (Math.abs(det) < 1e-12) {
      aR[i] = aG[i] = aB[i] = 0
      bb[i] = mP[i]
      continue
    }
    const k = 1 / det
    const a0 = (i00 * cR + i01 * cG + i02 * cB) * k
    const a1 = (i01 * cR + i11 * cG + i12 * cB) * k
    const a2 = (i02 * cR + i12 * cG + i22 * cB) * k
    aR[i] = a0
    aG[i] = a1
    aB[i] = a2
    bb[i] = mP[i] - a0 * mR[i] - a1 * mG[i] - a2 * mB[i]
  }
  const maR = boxMean(aR, w, h, r)
  const maG = boxMean(aG, w, h, r)
  const maB = boxMean(aB, w, h, r)
  const mb = boxMean(bb, w, h, r)
  const q = new Float32Array(n)
  for (let i = 0; i < n; i++) q[i] = maR[i] * R[i] + maG[i] * G[i] + maB[i] * B[i] + mb[i]
  return q
}

/**
 * Snap a selection's edge to the photo's real edges. Only a band around the current edge can
 * change, so the inside stays fully selected and far-away pixels never get pulled in.
 * `strength` 0..1: 0 keeps the edge as is, 1 follows the photo as closely as possible.
 */
export function refineEdges(mask: Float32Array, rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, strength = 1): Float32Array {
  if (strength <= 0) return mask
  const long = Math.max(w, h)
  const r = Math.max(2, Math.round(long * 0.008))
  const eps = 1e-4 + (1 - strength) * 4e-3
  // Band: within ~2r of the edge (where the mask, blurred, is neither 0 nor 1).
  const near = boxMean(mask, w, h, 2 * r)
  const out = new Float32Array(mask)
  // Work tile by tile and only where there is an edge, so the cost follows the length of the
  // outline, not the size of the photo. Each tile carries a margin so the filters see context.
  const T = 256
  const margin = 3 * r + 2
  for (let ty = 0; ty < h; ty += T) {
    for (let tx = 0; tx < w; tx += T) {
      const cx1 = Math.min(w, tx + T)
      const cy1 = Math.min(h, ty + T)
      let any = false
      for (let y = ty; y < cy1 && !any; y++)
        for (let x = tx; x < cx1; x++) {
          const b = near[y * w + x]
          if (b > 0.002 && b < 0.998) {
            any = true
            break
          }
        }
      if (!any) continue
      const x0 = Math.max(0, tx - margin)
      const y0 = Math.max(0, ty - margin)
      const x1 = Math.min(w, cx1 + margin)
      const y1 = Math.min(h, cy1 + margin)
      const tw = x1 - x0
      const th = y1 - y0
      const pm = new Float32Array(tw * th)
      const pi = new Uint8ClampedArray(tw * th * 4)
      for (let y = 0; y < th; y++) {
        const src = (y + y0) * w + x0
        pm.set(mask.subarray(src, src + tw), y * tw)
        pi.set(rgba.subarray(src * 4, (src + tw) * 4), y * tw * 4)
      }
      // Two passes: the second starts from the firmed-up first result, which pulls the edge
      // the rest of the way onto the photo's edge.
      const q1 = guidedFilter(pm, pi, tw, th, r, eps)
      for (let i = 0; i < q1.length; i++) q1[i] = Math.min(1, Math.max(0, (q1[i] - 0.5) * 1.6 + 0.5))
      const q = guidedFilter(q1, pi, tw, th, Math.max(2, Math.round(r / 2)), eps)
      for (let y = ty; y < cy1; y++) {
        for (let x = tx; x < cx1; x++) {
          const i = y * w + x
          const b = near[i]
          if (b <= 0.002 || b >= 0.998) continue
          // Firm up so edges don't go mushy, but keep partial values (hair, soft focus).
          let v = (q[(y - y0) * tw + (x - x0)] - 0.5) * 1.6 + 0.5
          v = v < 0 ? 0 : v > 1 ? 1 : v
          out[i] = mask[i] + (v - mask[i]) * strength
        }
      }
    }
  }
  return out
}

export const unionMasks = (a: Float32Array, b: Float32Array): Float32Array => {
  const o = new Float32Array(a.length)
  for (let i = 0; i < o.length; i++) o[i] = Math.max(a[i], b[i])
  return o
}

export const subtractMask = (a: Float32Array, b: Float32Array): Float32Array => {
  const o = new Float32Array(a.length)
  for (let i = 0; i < o.length; i++) o[i] = Math.min(a[i], 1 - b[i])
  return o
}

export const intersectMasks = (a: Float32Array, b: Float32Array): Float32Array => {
  const o = new Float32Array(a.length)
  for (let i = 0; i < o.length; i++) o[i] = Math.min(a[i], b[i])
  return o
}

export const invertMask = (a: Float32Array): Float32Array => {
  const o = new Float32Array(a.length)
  for (let i = 0; i < o.length; i++) o[i] = 1 - a[i]
  return o
}

/** Fraction of the frame a mask covers (pixels at least half selected). */
export function coverage(m: Float32Array): number {
  let s = 0
  for (let i = 0; i < m.length; i++) if (m[i] >= 0.5) s++
  return m.length ? s / m.length : 0
}

/** Label 4-connected components of pixels where `inside(i)` is true. Returns labels (0 = none) and sizes. */
function components(w: number, h: number, inside: (i: number) => boolean): { labels: Int32Array; sizes: number[]; touchesBorder: boolean[] } {
  const labels = new Int32Array(w * h)
  const sizes: number[] = [0]
  const touchesBorder: boolean[] = [false]
  const stack: number[] = []
  for (let s = 0; s < w * h; s++) {
    if (labels[s] || !inside(s)) continue
    const id = sizes.length
    sizes.push(0)
    touchesBorder.push(false)
    labels[s] = id
    stack.push(s)
    while (stack.length) {
      const i = stack.pop()!
      sizes[id]++
      const x = i % w
      const y = (i - x) / w
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesBorder[id] = true
      if (x > 0 && !labels[i - 1] && inside(i - 1)) { labels[i - 1] = id; stack.push(i - 1) }
      if (x < w - 1 && !labels[i + 1] && inside(i + 1)) { labels[i + 1] = id; stack.push(i + 1) }
      if (y > 0 && !labels[i - w] && inside(i - w)) { labels[i - w] = id; stack.push(i - w) }
      if (y < h - 1 && !labels[i + w] && inside(i + w)) { labels[i + w] = id; stack.push(i + w) }
    }
  }
  return { labels, sizes, touchesBorder }
}

/**
 * Tidy a selection: drop stray specks smaller than `minFrac` of the frame (keeping any piece
 * that contains one of `keep` points), and fill pinholes inside it smaller than `holeFrac`.
 */
export function cleanMask(
  m: Float32Array,
  w: number,
  h: number,
  { minFrac = 0.0004, holeFrac = 0.0004, keep = [] as Array<[number, number]> } = {}
): Float32Array {
  const out = new Float32Array(m)
  const n = w * h
  const isl = components(w, h, (i) => m[i] >= 0.5)
  const keepIds = new Set(keep.map(([x, y]) => isl.labels[Math.min(h - 1, Math.max(0, Math.floor(y * h))) * w + Math.min(w - 1, Math.max(0, Math.floor(x * w)))]))
  // Never remove the biggest piece.
  let biggest = 0
  for (let id = 1; id < isl.sizes.length; id++) if (isl.sizes[id] > (isl.sizes[biggest] ?? 0)) biggest = id
  for (let i = 0; i < n; i++) {
    const id = isl.labels[i]
    if (id && id !== biggest && !keepIds.has(id) && isl.sizes[id] < n * minFrac) out[i] = 0
  }
  const holes = components(w, h, (i) => out[i] < 0.5)
  for (let i = 0; i < n; i++) {
    const id = holes.labels[i]
    if (id && !holes.touchesBorder[id] && holes.sizes[id] < n * holeFrac) out[i] = 1
  }
  return out
}

export interface BrushDab {
  /** Centre in pixels. */
  x: number
  y: number
}

export interface BrushOptions {
  /** Radius in pixels. */
  radius: number
  /** 0..1: 1 = hard edge, 0 = soft all the way from the centre. */
  hardness: number
  /** Paint into the selection (add) or out of it (erase). */
  erase: boolean
  /** 0..1 strength of each dab (flow). */
  flow?: number
  /**
   * Auto mask (like Lightroom's): only paint pixels whose colour is close to the colour under
   * the brush centre, so you can brush along an edge without spilling over it.
   */
  autoMask?: { rgba: Uint8ClampedArray | Uint8Array; tolerance?: number }
}

/** Paint one dab of the brush into `mask` in place. Returns the changed pixel bounds or null. */
export function brushDab(mask: Float32Array, w: number, h: number, dab: BrushDab, o: BrushOptions): [number, number, number, number] | null {
  const r = Math.max(0.5, o.radius)
  const x0 = Math.max(0, Math.floor(dab.x - r))
  const x1 = Math.min(w - 1, Math.ceil(dab.x + r))
  const y0 = Math.max(0, Math.floor(dab.y - r))
  const y1 = Math.min(h - 1, Math.ceil(dab.y + r))
  if (x0 > x1 || y0 > y1) return null
  const hard = Math.min(0.99, Math.max(0, o.hardness))
  const flow = o.flow ?? 1
  let ref: [number, number, number] | null = null
  const am = o.autoMask
  if (am) {
    const cx = Math.min(w - 1, Math.max(0, Math.round(dab.x)))
    const cy = Math.min(h - 1, Math.max(0, Math.round(dab.y)))
    const c = (cy * w + cx) * 4
    ref = [am.rgba[c], am.rgba[c + 1], am.rgba[c + 2]]
  }
  const tol = am?.tolerance ?? 38
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - dab.x, y - dab.y) / r
      if (d >= 1) continue
      let a = d <= hard ? 1 : 1 - (d - hard) / (1 - hard)
      a = a * a * (3 - 2 * a) * flow
      const i = y * w + x
      if (ref && am) {
        const o4 = i * 4
        const dr = am.rgba[o4] - ref[0]
        const dg = am.rgba[o4 + 1] - ref[1]
        const db = am.rgba[o4 + 2] - ref[2]
        const dist = Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11) * 1.7
        if (dist >= tol) continue
        a *= dist <= tol * 0.6 ? 1 : 1 - (dist - tol * 0.6) / (tol * 0.4)
      }
      if (a <= 0) continue
      mask[i] = o.erase ? Math.min(mask[i], 1 - a) : Math.max(mask[i], a)
    }
  }
  return [x0, y0, x1, y1]
}

/** Paint a stroke from `a` to `b` (pixels), dabbing every quarter radius so it stays smooth. */
export function brushStroke(mask: Float32Array, w: number, h: number, a: BrushDab, b: BrushDab, o: BrushOptions): void {
  const dist = Math.hypot(b.x - a.x, b.y - a.y)
  const step = Math.max(1, o.radius * 0.25)
  const n = Math.max(1, Math.ceil(dist / step))
  for (let k = 0; k <= n; k++) {
    const t = k / n
    brushDab(mask, w, h, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, o)
  }
}

/** Pixels on the selection's outline (where it crosses 50%), for drawing marching edges. */
export function maskOutline(m: Float32Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (m[i] < 0.5) continue
      if ((x > 0 && m[i - 1] < 0.5) || (x < w - 1 && m[i + 1] < 0.5) || (y > 0 && m[i - w] < 0.5) || (y < h - 1 && m[i + w] < 0.5)) out[i] = 1
    }
  }
  return out
}
