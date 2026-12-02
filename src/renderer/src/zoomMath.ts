// View maths for the close-up (zoom and pan) view. Kept free of the DOM so it can be tested.

/** What the view shows: `z` screen pixels per photo pixel, centred on (cx, cy) in 0-1 photo coordinates. */
export interface Cam {
  z: number
  cx: number
  cy: number
}

/** Size of the photo (full resolution) and of the view (CSS pixels). */
export interface Frame {
  fullW: number
  fullH: number
  w: number
  h: number
}

/** The share of the photo's width and height that is in view at zoom `z`. */
export function spanAt(z: number, f: Frame): { rw: number; rh: number } {
  return { rw: f.w / (z * f.fullW), rh: f.h / (z * f.fullH) }
}

/** Keep the view on the photo. When the photo is smaller than the view on an axis, centre it. */
export function clampC(v: number, span: number): number {
  return span >= 1 ? 0.5 : Math.min(1 - span / 2, Math.max(span / 2, v))
}

export function clampCam(c: Cam, f: Frame): Cam {
  const { rw, rh } = spanAt(c.z, f)
  return { z: c.z, cx: clampC(c.cx, rw), cy: clampC(c.cy, rh) }
}

/** The zoom at which the whole photo fits the view. */
export function fitZoom(f: Frame): number {
  return f.w && f.fullW ? Math.min(f.w / f.fullW, f.h / f.fullH) : 1
}

/** The photo point (0-1) under a spot in the view given as a fraction (0-1) of the view's size. */
export function photoPointAt(c: Cam, fx: number, fy: number, f: Frame): { px: number; py: number } {
  const { rw, rh } = spanAt(c.z, f)
  return { px: c.cx - rw / 2 + fx * rw, py: c.cy - rh / 2 + fy * rh }
}

/** A point of the photo pinned to a spot in the view, so zooming happens around it. */
export interface Anchor {
  fx: number
  fy: number
  px: number
  py: number
}

/** The view at zoom `z` that keeps the anchor's photo point under its spot. */
export function anchoredCam(z: number, a: Anchor, f: Frame): Cam {
  const { rw, rh } = spanAt(z, f)
  return clampCam({ z, cx: a.px - (a.fx - 0.5) * rw, cy: a.py - (a.fy - 0.5) * rh }, f)
}

export const MAX_ZOOM = 8

/**
 * The next zoom for a Ctrl+wheel or pinch step. Continuous (small trackpad steps zoom a little,
 * a mouse notch about a quarter), snapping to 100% when a step crosses it so true pixels are easy
 * to land on. Returns the fit zoom when zooming out past it.
 */
export function wheelZoom(z: number, deltaY: number, fit: number): number {
  const next = z * Math.exp(-Math.max(-300, Math.min(300, deltaY)) * 0.0025)
  const max = Math.max(MAX_ZOOM, fit)
  if (next <= fit * 1.001) return fit
  if ((z < 0.999 && next > 1.001) || (z > 1.001 && next < 0.999)) return 1
  return Math.min(max, next)
}

/**
 * Move the shown view part of the way to the target, frame-rate independent. With an anchor, the
 * zoom eases in log space and the centre follows the anchor, so the point under the mouse stays
 * put the whole way. Returns `done` once it has arrived (and snaps exactly onto the target).
 */
export function stepTowards(cur: Cam, target: Cam, dtMs: number, f: Frame, anchor: Anchor | null, tauMs = 55): { cam: Cam; done: boolean } {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tauMs)
  const lz = Math.log(cur.z) + (Math.log(target.z) - Math.log(cur.z)) * k
  const z = Math.exp(lz)
  let cam: Cam
  if (anchor) cam = anchoredCam(z, anchor, f)
  else cam = clampCam({ z, cx: cur.cx + (target.cx - cur.cx) * k, cy: cur.cy + (target.cy - cur.cy) * k }, f)
  // Arrived when what's left is under a tenth of a screen pixel.
  const pxLeft = Math.max(
    Math.abs(target.z - cam.z) * Math.max(f.fullW, f.fullH),
    Math.abs(target.cx - cam.cx) * f.fullW * cam.z,
    Math.abs(target.cy - cam.cy) * f.fullH * cam.z
  )
  if (pxLeft < 0.1) return { cam: { ...target }, done: true }
  return { cam, done: false }
}

/** Where the photo lands in the view, in CSS pixels: its left/top edge and its drawn size. */
export function photoRect(c: Cam, f: Frame): { x: number; y: number; w: number; h: number } {
  const { rw, rh } = spanAt(c.z, f)
  return { x: -(c.cx - rw / 2) * f.fullW * c.z, y: -(c.cy - rh / 2) * f.fullH * c.z, w: f.fullW * c.z, h: f.fullH * c.z }
}

/**
 * The full-resolution tiles (of `size` photo pixels) that are in view, plus `margin` tiles around
 * it, nearest the centre first so the middle of the screen sharpens first.
 */
export function tilesInView(c: Cam, f: Frame, size: number, margin = 0): Array<{ tx: number; ty: number }> {
  const { rw, rh } = spanAt(c.z, f)
  const nx = Math.ceil(f.fullW / size)
  const ny = Math.ceil(f.fullH / size)
  const x0 = Math.max(0, Math.floor(((c.cx - rw / 2) * f.fullW) / size) - margin)
  const x1 = Math.min(nx - 1, Math.floor(((c.cx + rw / 2) * f.fullW - 1e-6) / size) + margin)
  const y0 = Math.max(0, Math.floor(((c.cy - rh / 2) * f.fullH) / size) - margin)
  const y1 = Math.min(ny - 1, Math.floor(((c.cy + rh / 2) * f.fullH - 1e-6) / size) + margin)
  const mx = (c.cx * f.fullW) / size - 0.5
  const my = (c.cy * f.fullH) / size - 0.5
  const out: Array<{ tx: number; ty: number }> = []
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) out.push({ tx, ty })
  out.sort((a, b) => Math.hypot(a.tx - mx, a.ty - my) - Math.hypot(b.tx - mx, b.ty - my))
  return out
}
