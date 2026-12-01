// Fast, approximate on-screen preview of Camera Raw style adjustments.
//
// This only drives what you see while editing (on a downscaled preview). Final files are
// rendered by Adobe Camera Raw inside Photoshop from the original at full resolution, so
// small differences between this preview and the export are expected.

import type { Adjustments } from './types'

const toLinear = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  toLinear[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
const toSrgb = (l: number): number => {
  const c = l <= 0 ? 0 : l >= 1 ? 1 : l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055
  return c
}
const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

const bump = (x: number, c: number): number => {
  const d = Math.abs(x - c) / 0.3
  return d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d)
}

/** How far the parametric tone curve moves a tone L (0..1); amounts are -100..100. */
export function curveOffset(L: number, shadows: number, darks: number, lights: number, highlights: number): number {
  const ends = Math.sin(Math.PI * Math.min(1, Math.max(0, L)))
  return (0.18 / 100) * ends * (shadows * bump(L, 0.125) + darks * bump(L, 0.375) + lights * bump(L, 0.625) + highlights * bump(L, 0.875))
}

/** Returns true when every value is zero (nothing to do). */
export function isNeutral(a: Partial<Adjustments>): boolean {
  return Object.values(a).every((v) => !v)
}

/**
 * Apply adjustments to one pixel (sRGB 0..1 in, sRGB 0..1 out).
 * Exposure and white balance are applied in linear light, tone and colour in display space.
 */
export function adjustPixel(r: number, g: number, b: number, a: Partial<Adjustments>, out: Float32Array): void {
  // Linear light
  let lr = toLinear[Math.round(r * 255)]
  let lg = toLinear[Math.round(g * 255)]
  let lb = toLinear[Math.round(b * 255)]
  const ev = a.exposure ?? 0
  if (ev) {
    const m = Math.pow(2, ev)
    lr *= m
    lg *= m
    lb *= m
  }
  const t = (a.temperature ?? 0) / 100
  const ti = (a.tint ?? 0) / 100
  if (t || ti) {
    lr *= 1 + 0.25 * t
    lb *= 1 - 0.25 * t
    lg *= 1 - 0.15 * ti
  }
  r = toSrgb(lr)
  g = toSrgb(lg)
  b = toSrgb(lb)

  const lum = () => 0.2126 * r + 0.7152 * g + 0.0722 * b
  const addAll = (d: number) => {
    r += d
    g += d
    b += d
  }

  // Tone
  let L = lum()
  const hi = (a.highlights ?? 0) / 100
  if (hi) addAll(hi * 0.35 * smooth(0.45, 1, L) * (hi < 0 ? L : 1 - L))
  const sh = (a.shadows ?? 0) / 100
  if (sh) addAll(sh * 0.35 * (1 - smooth(0, 0.55, L)) * (sh > 0 ? 1 - L : L))
  const wh = (a.whites ?? 0) / 100
  if (wh) addAll(wh * 0.2 * smooth(0.65, 1, L))
  const bl = (a.blacks ?? 0) / 100
  if (bl) addAll(bl * 0.2 * (1 - smooth(0, 0.35, L)))

  // Tone curve regions (Lightroom's parametric curve): each lifts or lowers one quarter of the
  // tonal range, with the ends of the curve held fixed.
  const ch = a.curveHighlights ?? 0
  const cli = a.curveLights ?? 0
  const cd = a.curveDarks ?? 0
  const cs = a.curveShadows ?? 0
  if (ch || cli || cd || cs) addAll(curveOffset(lum(), cs, cd, cli, ch))

  const c = (a.contrast ?? 0) / 100
  if (c) {
    const k = 1 + c * 0.6
    r = 0.5 + (r - 0.5) * k
    g = 0.5 + (g - 0.5) * k
    b = 0.5 + (b - 0.5) * k
  }
  // Clarity / texture: midtone contrast (a global stand-in for local contrast).
  const cl = ((a.clarity ?? 0) + 0.5 * (a.texture ?? 0)) / 100
  if (cl) {
    L = lum()
    const mid = 1 - Math.abs(2 * L - 1)
    const k = 1 + cl * 0.5 * mid
    r = L + (r - L) * k + (L - 0.5) * cl * 0.3 * mid
    g = L + (g - L) * k + (L - 0.5) * cl * 0.3 * mid
    b = L + (b - L) * k + (L - 0.5) * cl * 0.3 * mid
  }
  const dh = (a.dehaze ?? 0) / 100
  if (dh) {
    const k = 1 + dh * 0.4
    r = (r - 0.08 * dh) * k
    g = (g - 0.08 * dh) * k
    b = (b - 0.08 * dh) * k
  }

  // Colour
  L = lum()
  const sat = (a.saturation ?? 0) / 100 + (dh > 0 ? dh * 0.2 : 0)
  const vib = (a.vibrance ?? 0) / 100
  if (sat || vib) {
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const curSat = mx > 0 ? (mx - mn) / mx : 0
    const k = 1 + sat + vib * (1 - curSat)
    r = L + (r - L) * k
    g = L + (g - L) * k
    b = L + (b - L) * k
  }
  out[0] = r < 0 ? 0 : r > 1 ? 1 : r
  out[1] = g < 0 ? 0 : g > 1 ? 1 : g
  out[2] = b < 0 ? 0 : b > 1 ? 1 : b
}

export interface PreviewLayer {
  adjustments: Partial<Adjustments>
  /** Per-pixel weight 0..1 (same size as the image). Undefined = whole image. */
  mask?: Float32Array
}

/** Apply a stack of layers (global first, then each pin) to RGBA pixels in place. */
export function renderPreview(pixels: Uint8ClampedArray, layers: PreviewLayer[]): void {
  const tmp = new Float32Array(3)
  const active = layers.filter((l) => !isNeutral(l.adjustments))
  if (!active.length) return
  const n = pixels.length / 4
  for (let i = 0; i < n; i++) {
    const o = i * 4
    let r = pixels[o] / 255
    let g = pixels[o + 1] / 255
    let b = pixels[o + 2] / 255
    for (const layer of active) {
      const w = layer.mask ? layer.mask[i] : 1
      if (w <= 0.002) continue
      adjustPixel(r, g, b, layer.adjustments, tmp)
      r += (tmp[0] - r) * w
      g += (tmp[1] - g) * w
      b += (tmp[2] - b) * w
    }
    pixels[o] = r * 255
    pixels[o + 1] = g * 255
    pixels[o + 2] = b * 255
  }
}
