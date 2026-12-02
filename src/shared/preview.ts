// On-screen preview of Camera Raw style adjustments, and the colour science auto colour uses to
// measure what its slider values will do.
//
// This drives what you see while editing (on a downscaled preview). Final files are rendered
// by Adobe Camera Raw inside Photoshop from the original at full resolution, so small
// differences between this preview and the export are expected. The model follows Camera
// Raw's order and spaces:
// - White balance is a chromatic adaptation (Bradford) between colour temperatures, shifted in
//   mireds like Camera Raw's Temperature slider, in linear light. Exposure is a linear gain.
// - Tone (highlights, shadows, whites, blacks, curve, contrast, clarity, dehaze) changes
//   brightness only, applied as a ratio in linear light, so hues and saturation don't drift
//   the way they do when tones are pushed per channel. Bright colours roll off to white
//   instead of clipping to a different hue.
// - Colour (vibrance, saturation, colour mixer, colour grading) works in OKLab, a perceptual
//   space where changing chroma or lightness keeps the hue the eye sees. Vibrance protects skin.

import { COLOR_BANDS, type Adjustments } from './types'

// ---------- transfer functions ----------

const toLinear = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  toLinear[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
export const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
/** Linear -> sRGB, unclamped above 1 (tone sliders can bring overflow back). */
export const linearToSrgb = (l: number): number => (l <= 0 ? 0 : l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055)

const ENC_N = 4096
const encLut = new Float32Array(ENC_N + 1)
for (let i = 0; i <= ENC_N; i++) encLut[i] = linearToSrgb(i / ENC_N)
/** Fast linear -> sRGB for 0..1 (clamped). */
const encode = (l: number): number => {
  if (l <= 0) return 0
  if (l >= 1) return 1
  const x = l * ENC_N
  const i = x | 0
  return encLut[i] + (encLut[i + 1] - encLut[i]) * (x - i)
}

const decLut = new Float32Array(ENC_N + 1)
for (let i = 0; i <= ENC_N; i++) decLut[i] = srgbToLinear(i / ENC_N)
/** Fast sRGB -> linear for 0..1 (clamped). */
const decode = (c: number): number => {
  if (c <= 0) return 0
  if (c >= 1) return 1
  const x = c * ENC_N
  const i = x | 0
  return decLut[i] + (decLut[i + 1] - decLut[i]) * (x - i)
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

// ---------- white balance (chromatic adaptation) ----------

type M3 = [number, number, number, number, number, number, number, number, number]
const mul = (a: M3, b: M3): M3 => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
]
const apply3 = (m: M3, v: [number, number, number]): [number, number, number] => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2]
]
const RGB_TO_XYZ: M3 = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041]
const XYZ_TO_RGB: M3 = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252]
const BRADFORD: M3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296]
const BRADFORD_INV: M3 = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867]

/** Chromaticity (x, y) of a black body at `kelvin` (Kim et al. cubic fit, 1667-25000 K). */
export function planckianXy(kelvin: number): [number, number] {
  const T = Math.min(25000, Math.max(1667, kelvin))
  const t = 1e3 / T
  const x = T <= 4000 ? -0.2661239 * t ** 3 - 0.234358 * t ** 2 + 0.8776956 * t + 0.17991 : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039
  const y =
    T <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483
  return [x, y]
}

/** The as-shot reference: shifts are relative to this (Camera Raw raw files use mireds too). */
const REF_MIRED = 1e6 / 5500

/**
 * The linear-RGB matrix for a relative Temperature / Tint (-100..100). Temperature moves the
 * assumed light in mireds (+100 = 100 mireds bluer light, so the photo turns warmer), tint moves
 * it off the black-body line (+ = greener light assumed, so the photo turns magenta).
 * Brightness of white is kept.
 */
export function whiteBalanceMatrix(temperature: number, tint: number): M3 {
  const srcMired = Math.max(20, REF_MIRED - temperature)
  const [x0, y0] = planckianXy(1e6 / REF_MIRED)
  let [x1, y1] = planckianXy(1e6 / srcMired)
  // Tint: move the assumed light perpendicular to the black-body line (in uv), green for +.
  if (tint) {
    const toUv = (x: number, y: number) => [(4 * x) / (-2 * x + 12 * y + 3), (6 * y) / (-2 * x + 12 * y + 3)]
    const [u, v] = toUv(x1, y1)
    const [ua, va] = toUv(...planckianXy(1e6 / (srcMired + 5)))
    const [ub, vb] = toUv(...planckianXy(1e6 / (srcMired - 5)))
    let nu = -(vb - va)
    let nv = ub - ua
    const len = Math.hypot(nu, nv) || 1
    nu /= len
    nv /= len
    // Make the normal point toward green (higher v).
    if (nv < 0) {
      nu = -nu
      nv = -nv
    }
    const d = (tint / 100) * 0.035
    const u2 = u + nu * d
    const v2 = v + nv * d
    x1 = (3 * u2) / (2 * u2 - 8 * v2 + 4)
    y1 = (2 * v2) / (2 * u2 - 8 * v2 + 4)
  }
  const xyz = (x: number, y: number): [number, number, number] => [x / y, 1, (1 - x - y) / y]
  const src = apply3(BRADFORD, xyz(x1, y1))
  const dst = apply3(BRADFORD, xyz(x0, y0))
  const diag: M3 = [dst[0] / src[0], 0, 0, 0, dst[1] / src[1], 0, 0, 0, dst[2] / src[2]]
  let m = mul(XYZ_TO_RGB, mul(BRADFORD_INV, mul(diag, mul(BRADFORD, RGB_TO_XYZ))))
  // Keep the brightness of white.
  const w = apply3(m, [1, 1, 1])
  const Y = 0.2126 * w[0] + 0.7152 * w[1] + 0.0722 * w[2]
  m = m.map((v) => v / Y) as M3
  return m
}

// ---------- OKLab ----------

export function linearToOklab(r: number, g: number, b: number, out: Float32Array | number[]): void {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
}
export function oklabToLinear(L: number, a: number, b: number, out: Float32Array | number[]): void {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  out[0] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  out[1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  out[2] = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
}

const TAU = Math.PI * 2
/** OKLab hue angle (radians, 0..2π) of a fully saturated colour at an HSV hue in degrees. */
function hsvHueToOk(deg: number): number {
  const h = (((deg % 360) + 360) % 360) / 60
  const x = 1 - Math.abs((h % 2) - 1)
  const [r, g, b] = h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x]
  const o = [0, 0, 0]
  linearToOklab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), o)
  return (Math.atan2(o[2], o[1]) + TAU) % TAU
}

/** Lightroom's colour mixer band centres (red 0°, orange 30°, ... magenta 300°) as OKLab hues. */
const BAND_DEG = [0, 30, 60, 120, 180, 240, 270, 300]
// Red is centred a little toward magenta in OKLab terms so skin (between red and orange) splits
// between red and orange the way it does in Lightroom.
export const BAND_OK = BAND_DEG.map(hsvHueToOk)

/** Weights of the 8 colour bands for an OKLab hue (each pixel belongs to its two nearest bands). */
export function bandWeights(h: number, out: Float32Array): void {
  out.fill(0)
  for (let i = 0; i < 8; i++) {
    const c0 = BAND_OK[i]
    const c1 = BAND_OK[(i + 1) % 8]
    const span = (c1 - c0 + TAU) % TAU
    const d = (h - c0 + TAU) % TAU
    if (d <= span) {
      const t = d / span
      // Smooth crossfade so a hue slider never makes a visible step.
      const s = t * t * (3 - 2 * t)
      out[i] += 1 - s
      out[(i + 1) % 8] += s
      return
    }
  }
}

/** Grading wheel direction: hue in degrees (0 red, 120 green, 240 blue) -> OKLab unit a, b. */
const gradeDir = (deg: number): [number, number] => {
  const h = hsvHueToOk(deg)
  return [Math.cos(h), Math.sin(h)]
}

/** OKLab hue of typical skin (all skin tones share a narrow hue range; only lightness varies). */
export const SKIN_HUE = 0.98 // ≈ 56°
/** 0..1: how skin-like an OKLab hue / chroma is (used to protect skin from vibrance). */
export function skinLikeness(h: number, C: number): number {
  let d = Math.abs(h - SKIN_HUE)
  if (d > Math.PI) d = TAU - d
  const hueW = 1 - smooth(0.17, 0.42, d)
  const chromaW = smooth(0.015, 0.035, C) * (1 - smooth(0.16, 0.22, C))
  return hueW * chromaW
}

// ---------- prepared adjustments ----------

interface Prepared {
  wb: M3 | null
  gain: number
  tone: boolean
  hi: number
  sh: number
  wh: number
  bl: number
  cs: number
  cd: number
  cli: number
  ch: number
  con: number
  cl: number
  dh: number
  color: boolean
  sat: number
  vib: number
  hue: Float32Array
  satB: Float32Array
  lumB: Float32Array
  hsl: boolean
  grade: boolean
  gS: [number, number, number]
  gM: [number, number, number]
  gH: [number, number, number]
  gG: [number, number, number]
  blend: number
  balance: number
}

function prepare(a: Partial<Adjustments>): Prepared {
  const v = (k: keyof Adjustments) => a[k] ?? 0
  const t = v('temperature')
  const ti = v('tint')
  const hue = new Float32Array(8)
  const satB = new Float32Array(8)
  const lumB = new Float32Array(8)
  COLOR_BANDS.forEach((b, i) => {
    hue[i] = v(`hue${b}` as keyof Adjustments) / 100
    satB[i] = v(`sat${b}` as keyof Adjustments) / 100
    lumB[i] = v(`lum${b}` as keyof Adjustments) / 100
  })
  const hsl = hue.some(Boolean) || satB.some(Boolean) || lumB.some(Boolean)
  const zone = (h: keyof Adjustments, s: keyof Adjustments, l: keyof Adjustments): [number, number, number] => {
    const [da, db] = gradeDir(v(h))
    const amt = (v(s) / 100) * 0.07
    return [da * amt, db * amt, (v(l) / 100) * 0.12]
  }
  const gS = zone('gradeShadowHue', 'gradeShadowSat', 'gradeShadowLum')
  const gM = zone('gradeMidHue', 'gradeMidSat', 'gradeMidLum')
  const gH = zone('gradeHighHue', 'gradeHighSat', 'gradeHighLum')
  const gG = zone('gradeGlobalHue', 'gradeGlobalSat', 'gradeGlobalLum')
  const grade = [gS, gM, gH, gG].some((z) => z.some(Boolean))
  const dh = v('dehaze') / 100
  const p: Prepared = {
    wb: t || ti ? whiteBalanceMatrix(t, ti) : null,
    gain: Math.pow(2, v('exposure')),
    tone: false,
    hi: v('highlights') / 100,
    sh: v('shadows') / 100,
    wh: v('whites') / 100,
    bl: v('blacks') / 100,
    cs: v('curveShadows'),
    cd: v('curveDarks'),
    cli: v('curveLights'),
    ch: v('curveHighlights'),
    con: v('contrast') / 100,
    cl: (v('clarity') + 0.5 * v('texture')) / 100,
    dh,
    color: false,
    sat: v('saturation') / 100 + (dh > 0 ? dh * 0.2 : 0),
    vib: v('vibrance') / 100,
    hue,
    satB,
    lumB,
    hsl,
    grade,
    gS,
    gM,
    gH,
    gG,
    blend: 0.5 + v('gradeBlending') / 100,
    balance: v('gradeBalance') / 100
  }
  p.tone = !!(p.hi || p.sh || p.wh || p.bl || p.cs || p.cd || p.cli || p.ch || p.con || p.cl || p.dh)
  p.color = !!(p.sat || p.vib || hsl || grade)
  return p
}

/** Brightness (display-referred, 0..1, may exceed 1) after the tone sliders. */
function toneValue(v: number, p: Prepared): number {
  const L = v > 1 ? 1 : v
  if (p.hi) v += p.hi * 0.35 * smooth(0.45, 1, L) * (p.hi < 0 ? Math.max(L, v) : 1 - L)
  if (p.sh) v += p.sh * 0.35 * (1 - smooth(0, 0.55, L)) * (p.sh > 0 ? 1 - L : L)
  if (p.wh) v += p.wh * 0.2 * smooth(0.65, 1, L)
  if (p.bl) v += p.bl * 0.2 * (1 - smooth(0, 0.35, L))
  if (p.cs || p.cd || p.cli || p.ch) v += curveOffset(v, p.cs, p.cd, p.cli, p.ch)
  if (p.con && v > 0 && v < 1) {
    // S-curve pivoting on the midtones: both ends stay put, slope 1 ± 0.6 in the middle.
    v -= p.con * 0.0955 * Math.sin(TAU * v)
  }
  if (p.cl) {
    const x = Math.min(1, Math.max(0, v))
    const mid = 1 - Math.abs(2 * x - 1)
    v += (x - 0.5) * p.cl * 0.45 * mid
  }
  if (p.dh) v = (v - 0.08 * p.dh) * (1 + 0.4 * p.dh)
  return v
}

const lab = new Float32Array(3)
const rgbTmp = new Float32Array(3)
const bw = new Float32Array(8)

/**
 * Apply adjustments to one pixel (sRGB 0..1 in, sRGB 0..1 out). For many pixels with the same
 * settings, use makeAdjuster (it prepares the settings once).
 */
export function adjustPixel(r: number, g: number, b: number, a: Partial<Adjustments>, out: Float32Array): void {
  makeAdjuster(a)(decode(r), decode(g), decode(b), out)
  out[0] = encode(out[0])
  out[1] = encode(out[1])
  out[2] = encode(out[2])
}

/** A fast per-pixel function for one set of adjustments: linear RGB in, linear RGB (0..1) out. */
export function makeAdjuster(a: Partial<Adjustments>): (lr: number, lg: number, lb: number, out: Float32Array) => void {
  const p = prepare(a)
  return (lr, lg, lb, out) => adjustLinear(lr, lg, lb, p, out)
}

/** The core: linear RGB in, linear RGB (0..1) out. */
function adjustLinear(lr: number, lg: number, lb: number, p: Prepared, out: Float32Array): void {
  if (p.wb) {
    const m = p.wb
    const r = m[0] * lr + m[1] * lg + m[2] * lb
    const g = m[3] * lr + m[4] * lg + m[5] * lb
    const b = m[6] * lr + m[7] * lg + m[8] * lb
    lr = r > 0 ? r : 0
    lg = g > 0 ? g : 0
    lb = b > 0 ? b : 0
  }
  if (p.gain !== 1) {
    lr *= p.gain
    lg *= p.gain
    lb *= p.gain
  }
  if (p.tone) {
    const Y = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
    const v = Y <= 1 ? encode(Y) : linearToSrgb(Y)
    const v2 = toneValue(v, p)
    if (Y > 1e-6) {
      const Y2 = v2 <= 0 ? 0 : srgbToLinear(v2)
      const k = Y2 / Y
      lr *= k
      lg *= k
      lb *= k
    } else {
      const add = v2 <= 0 ? 0 : srgbToLinear(v2)
      lr += add
      lg += add
      lb += add
    }
  }
  // Bright colours roll off toward white (keeping their brightness) rather than clipping to a
  // different hue.
  let mx = lr > lg ? (lr > lb ? lr : lb) : lg > lb ? lg : lb
  if (mx > 1) {
    const Y = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb
    if (Y >= 1) {
      lr = lg = lb = 1
    } else {
      const t = (mx - 1) / (mx - Y)
      lr += (Y - lr) * t
      lg += (Y - lg) * t
      lb += (Y - lb) * t
    }
    mx = 1
  }
  if (p.color) {
    linearToOklab(lr, lg, lb, lab)
    let L = lab[0]
    let A = lab[1]
    let B = lab[2]
    let C = Math.hypot(A, B)
    let h = (Math.atan2(B, A) + TAU) % TAU
    if (p.hsl && C > 1e-4) {
      bandWeights(h, bw)
      let dh = 0
      let ds = 0
      let dl = 0
      for (let i = 0; i < 8; i++) {
        if (!bw[i]) continue
        dh += bw[i] * p.hue[i]
        ds += bw[i] * p.satB[i]
        dl += bw[i] * p.lumB[i]
      }
      // Hue ±100 moves about halfway to the neighbouring colour (≈ ±0.45 rad).
      h += dh * 0.45
      C *= 1 + ds
      L += dl * 0.22 * Math.min(1, C / 0.08)
    }
    if (p.vib || p.sat) {
      let k = 1 + p.sat
      if (p.vib) {
        // Vibrance lifts muted colours most and leaves skin mostly alone.
        const muted = 1 - Math.min(1, C / 0.22)
        const protect = p.vib > 0 ? 1 - 0.7 * skinLikeness(h, C) : 1
        k *= 1 + p.vib * 0.9 * muted * protect
      }
      C *= k < 0 ? 0 : k
    }
    A = C * Math.cos(h)
    B = C * Math.sin(h)
    if (p.grade) {
      // Zone weights: balance moves the split point, blending widens the overlap.
      const pivot = 0.5 + p.balance * 0.25
      const width = 0.12 + p.blend * 0.5
      const wS = 1 - smooth(pivot - width, pivot, L)
      const wH = smooth(pivot, pivot + width, L)
      const wM = Math.max(0, 1 - wS - wH) * (1 - Math.abs(L - pivot) / (0.5 + width))
      const ends = Math.min(1, L * 6) * Math.min(1, (1.02 - L) * 6)
      A += (p.gS[0] * wS + p.gM[0] * wM + p.gH[0] * wH + p.gG[0]) * ends
      B += (p.gS[1] * wS + p.gM[1] * wM + p.gH[1] * wH + p.gG[1]) * ends
      L += p.gS[2] * wS + p.gM[2] * wM + p.gH[2] * wH + p.gG[2]
    }
    oklabToLinear(L, A, B, rgbTmp)
    // Out of gamut: pull chroma in until it fits (keeps hue and lightness).
    const out = (v: Float32Array) => v[0] < -1e-4 || v[1] < -1e-4 || v[2] < -1e-4 || v[0] > 1.0001 || v[1] > 1.0001 || v[2] > 1.0001
    if (out(rgbTmp)) {
      let lo = 0
      let hi = 1
      for (let it = 0; it < 10; it++) {
        const mid = (lo + hi) / 2
        oklabToLinear(L, A * mid, B * mid, rgbTmp)
        if (out(rgbTmp)) hi = mid
        else lo = mid
      }
      oklabToLinear(L, A * lo, B * lo, rgbTmp)
    }
    lr = rgbTmp[0]
    lg = rgbTmp[1]
    lb = rgbTmp[2]
  }
  out[0] = lr < 0 ? 0 : lr > 1 ? 1 : lr
  out[1] = lg < 0 ? 0 : lg > 1 ? 1 : lg
  out[2] = lb < 0 ? 0 : lb > 1 ? 1 : lb
}

export interface PreviewLayer {
  adjustments: Partial<Adjustments>
  /** Per-pixel weight 0..1 (same size as the image). Undefined = whole image. */
  mask?: Float32Array
}

const LUT_N = 41

/**
 * Every adjustment here depends only on a pixel's own colour, so each layer is baked into a
 * 41x41x41 colour lookup table (the way pro tools preview grades) and pixels are looked up with
 * tetrahedral interpolation. This keeps slider dragging fast however many controls are in use.
 */
export function bakeLut(a: Partial<Adjustments>): Float32Array {
  const p = prepare(a)
  const N = LUT_N
  const lut = new Float32Array(N * N * N * 3)
  const tmp = new Float32Array(3)
  let o = 0
  for (let bi = 0; bi < N; bi++)
    for (let gi = 0; gi < N; gi++)
      for (let ri = 0; ri < N; ri++) {
        adjustLinear(decode(ri / (N - 1)), decode(gi / (N - 1)), decode(bi / (N - 1)), p, tmp)
        lut[o++] = encode(tmp[0])
        lut[o++] = encode(tmp[1])
        lut[o++] = encode(tmp[2])
      }
  return lut
}

/** Look up a display-space colour (0..1) in a baked table (tetrahedral interpolation). */
export function lookupLut(lut: Float32Array, r: number, g: number, b: number, out: Float32Array): void {
  const N1 = LUT_N - 1
  const fr = (r <= 0 ? 0 : r >= 1 ? 1 : r) * N1
  const fg = (g <= 0 ? 0 : g >= 1 ? 1 : g) * N1
  const fb = (b <= 0 ? 0 : b >= 1 ? 1 : b) * N1
  const r0 = fr >= N1 ? N1 - 1 : fr | 0
  const g0 = fg >= N1 ? N1 - 1 : fg | 0
  const b0 = fb >= N1 ? N1 - 1 : fb | 0
  const dr = fr - r0
  const dg = fg - g0
  const db = fb - b0
  const sr = 3
  const sg = 3 * LUT_N
  const sb = 3 * LUT_N * LUT_N
  const base = r0 * sr + g0 * sg + b0 * sb
  // Pick the tetrahedron containing the point and walk its edges from c000 to c111.
  let s1: number, s2: number, w0: number, w1: number, w2: number, w3: number
  if (dr >= dg) {
    if (dg >= db) {
      s1 = sr; s2 = sr + sg; w0 = 1 - dr; w1 = dr - dg; w2 = dg - db; w3 = db
    } else if (dr >= db) {
      s1 = sr; s2 = sr + sb; w0 = 1 - dr; w1 = dr - db; w2 = db - dg; w3 = dg
    } else {
      s1 = sb; s2 = sr + sb; w0 = 1 - db; w1 = db - dr; w2 = dr - dg; w3 = dg
    }
  } else if (db >= dg) {
    s1 = sb; s2 = sg + sb; w0 = 1 - db; w1 = db - dg; w2 = dg - dr; w3 = dr
  } else if (db >= dr) {
    s1 = sg; s2 = sg + sb; w0 = 1 - dg; w1 = dg - db; w2 = db - dr; w3 = dr
  } else {
    s1 = sg; s2 = sr + sg; w0 = 1 - dg; w1 = dg - dr; w2 = dr - db; w3 = db
  }
  const s3 = sr + sg + sb
  for (let c = 0; c < 3; c++) {
    const i = base + c
    out[c] = w0 * lut[i] + w1 * lut[i + s1] + w2 * lut[i + s2] + w3 * lut[i + s3]
  }
}

/** Apply a stack of layers (global first, then each pin) to RGBA pixels in place. */
export function renderPreview(pixels: Uint8ClampedArray, layers: PreviewLayer[]): void {
  const tmp = new Float32Array(3)
  const active = layers.filter((l) => !isNeutral(l.adjustments)).map((l) => ({ lut: bakeLut(l.adjustments), mask: l.mask }))
  if (!active.length) return
  const n = pixels.length / 4
  for (let i = 0; i < n; i++) {
    const o = i * 4
    // Each layer is rendered from the layer below and blended through its mask in display
    // space, the way the exported Photoshop layers and masks combine.
    let r = pixels[o] / 255
    let g = pixels[o + 1] / 255
    let b = pixels[o + 2] / 255
    for (const layer of active) {
      const w = layer.mask ? layer.mask[i] : 1
      if (w <= 0.002) continue
      lookupLut(layer.lut, r, g, b, tmp)
      r += (tmp[0] - r) * w
      g += (tmp[1] - g) * w
      b += (tmp[2] - b) * w
    }
    pixels[o] = r * 255 + 0.5
    pixels[o + 1] = g * 255 + 0.5
    pixels[o + 2] = b * 255 + 0.5
  }
}
