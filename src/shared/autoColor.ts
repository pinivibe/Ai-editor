// One-click auto colour: measures the photo and sets the whole-photo sliders the way a careful
// colourist would, before any creative look.
//
// Everything is measured, not guessed: the photo is sampled, candidate slider values are
// rendered through the same colour engine as the preview (shared/preview), and each value is
// chosen from what it actually does to the pixels.
// 1. White balance from the near-neutral pixels (greys and whites), solved for the exact
//    Temperature / Tint that make them neutral, keeping some of the mood of warm light.
// 2. Exposure from the photo's key (log-average brightness), so dark and bright scenes keep
//    their character instead of everything going to middle grey.
// 3. Highlights / shadows only as much as clipping and blocked shadows need, then whites and
//    blacks set so the tones fill the range without clipping (Lightroom's "shift-click" points).
// 4. Contrast, vibrance and dehaze from how flat, muted or hazy the photo measures.
// 5. Skin guard: skin is measured after everything else and pulled back into the natural skin
//    hue and saturation range with the colour mixer (orange / red), so faces are never orange,
//    grey, magenta or green.
// The result is ordinary slider values, so the photographer can tweak any of them.

import { ADJUSTMENT_RANGES, clampAdjustments, type Adjustments } from './types'
import { linearToOklab, linearToSrgb, makeAdjuster, SKIN_HUE, skinLikeness, srgbToLinear } from './preview'

/** Linear-RGB samples of a photo (with their positions), for measuring candidate settings. */
export interface Samples {
  r: Float32Array
  g: Float32Array
  b: Float32Array
  /** Normalised positions (0..1). */
  x: Float32Array
  y: Float32Array
  n: number
}

const DEG = 180 / Math.PI

/** Takes about `count` evenly spread pixels from RGBA data. */
export function samplePixels(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, count = 60000): Samples {
  const step = Math.max(1, Math.sqrt((width * height) / count))
  const cols = Math.max(1, Math.floor(width / step))
  const rows = Math.max(1, Math.floor(height / step))
  const n = cols * rows
  const s: Samples = { r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), x: new Float32Array(n), y: new Float32Array(n), n }
  let k = 0
  for (let j = 0; j < rows; j++) {
    const py = Math.min(height - 1, Math.floor((j + 0.5) * step))
    for (let i = 0; i < cols; i++) {
      const px = Math.min(width - 1, Math.floor((i + 0.5) * step))
      const o = (py * width + px) * 4
      s.r[k] = srgbToLinear(rgba[o] / 255)
      s.g[k] = srgbToLinear(rgba[o + 1] / 255)
      s.b[k] = srgbToLinear(rgba[o + 2] / 255)
      s.x[k] = px / width
      s.y[k] = py / height
      k++
    }
  }
  return s
}

/** What a set of adjustments does to the samples: tones (display brightness) and OKLab colour. */
interface Rendered {
  /** Display brightness of each sample's luminance, 0..1. */
  v: Float32Array
  L: Float32Array
  a: Float32Array
  b: Float32Array
  /** Max channel, display, 0..1. */
  max: Float32Array
}

function render(s: Samples, adj: Partial<Adjustments>, withColor = true): Rendered {
  const f = makeAdjuster(adj)
  const out = new Float32Array(3)
  const lab = new Float32Array(3)
  const R: Rendered = { v: new Float32Array(s.n), L: new Float32Array(withColor ? s.n : 0), a: new Float32Array(withColor ? s.n : 0), b: new Float32Array(withColor ? s.n : 0), max: new Float32Array(s.n) }
  for (let i = 0; i < s.n; i++) {
    f(s.r[i], s.g[i], s.b[i], out)
    const Y = 0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2]
    R.v[i] = linearToSrgb(Y)
    R.max[i] = linearToSrgb(Math.max(out[0], out[1], out[2]))
    if (withColor) {
      linearToOklab(out[0], out[1], out[2], lab)
      R.L[i] = lab[0]
      R.a[i] = lab[1]
      R.b[i] = lab[2]
    }
  }
  return R
}

/** The value below which fraction `q` of the values fall. */
function percentile(values: Float32Array, q: number): number {
  const hist = new Uint32Array(1024)
  for (let i = 0; i < values.length; i++) hist[Math.min(1023, Math.max(0, Math.floor(values[i] * 1023)))]++
  const target = q * values.length
  let acc = 0
  for (let i = 0; i < 1024; i++) {
    acc += hist[i]
    if (acc >= target) return i / 1023
  }
  return 1
}

const fraction = (values: Float32Array, test: (v: number) => boolean): number => {
  let c = 0
  for (let i = 0; i < values.length; i++) if (test(values[i])) c++
  return values.length ? c / values.length : 0
}

export interface SkinRegion {
  /** [left, top, right, bottom], fractions of the photo. */
  box: [number, number, number, number]
}

/** Measurements shown to Claude and used by the corrections. */
export interface ColorAnalysis {
  /** Display brightness percentiles (0..1). */
  p01: number
  p05: number
  p50: number
  p95: number
  p99: number
  /** Log-average linear luminance (the photo's key). */
  key: number
  /** Fraction of pixels clipped to white / crushed to black. */
  clippedHighlights: number
  crushedShadows: number
  /** Colour cast of the near-neutral pixels (OKLab a = green-/magenta+, b = blue-/yellow+). */
  cast: { a: number; b: number; neutrals: number }
  /** Median colourfulness (OKLab chroma). */
  chroma: number
  /** 0..1, how hazy/milky the darkest tones are. */
  haze: number
  /** Skin measured in the photo (OKLab), when skin was found. */
  skin?: { fraction: number; L: number; hueDeg: number; chroma: number }
}

/** Which samples are skin: inside the given boxes (when known) and skin-coloured. */
function skinWeights(s: Samples, R: Rendered, boxes?: SkinRegion[]): Float32Array {
  const w = new Float32Array(s.n)
  for (let i = 0; i < s.n; i++) {
    if (boxes) {
      if (!boxes.some(({ box: [l, t, r, b] }) => s.x[i] >= l && s.x[i] <= r && s.y[i] >= t && s.y[i] <= b)) continue
    }
    const L = R.L[i]
    if (L < 0.3 || L > 0.93) continue
    const C = Math.hypot(R.a[i], R.b[i])
    const h = Math.atan2(R.b[i], R.a[i])
    // Wider hue window than skinLikeness (the photo may still have a cast here).
    let d = Math.abs(h - SKIN_HUE)
    if (d > Math.PI) d = 2 * Math.PI - d
    if (d > 0.55 || C < 0.02 || C > 0.2) continue
    w[i] = boxes ? 1 - d / 0.55 : skinLikeness(h, C)
  }
  return w
}

function measureSkin(R: Rendered, w: Float32Array): { fraction: number; L: number; a: number; b: number; hueDeg: number; chroma: number } | undefined {
  let sw = 0
  let L = 0
  let a = 0
  let b = 0
  let count = 0
  for (let i = 0; i < w.length; i++) {
    if (!w[i]) continue
    sw += w[i]
    L += w[i] * R.L[i]
    a += w[i] * R.a[i]
    b += w[i] * R.b[i]
    count++
  }
  if (!sw || count < 30) return undefined
  L /= sw
  a /= sw
  b /= sw
  return { fraction: count / w.length, L, a, b, hueDeg: ((Math.atan2(b, a) * DEG) + 360) % 360, chroma: Math.hypot(a, b) }
}

/** Near-neutral pixels' average linear colour and OKLab cast (iteratively refined). */
function findNeutrals(s: Samples, R: Rendered): { r: number; g: number; b: number; a: number; bb: number; fraction: number } | undefined {
  // Start from the grey-world estimate of the less colourful pixels (median, robust to big
  // coloured areas), then home in on the pixels that really are grey.
  const as: number[] = []
  const bs: number[] = []
  for (let i = 0; i < s.n; i += 3) {
    if (R.L[i] < 0.3 || R.max[i] > 0.985 || Math.hypot(R.a[i], R.b[i]) > 0.12) continue
    as.push(R.a[i])
    bs.push(R.b[i])
  }
  const median = (v: number[]) => (v.length ? v.sort((x, y) => x - y)[v.length >> 1] : 0)
  let ca = median(as)
  let cb = median(bs)
  let res: { r: number; g: number; b: number; a: number; bb: number; fraction: number } | undefined
  for (const radius of [0.07, 0.05, 0.038, 0.03, 0.025, 0.025]) {
    let sw = 0
    let sr = 0
    let sg = 0
    let sb = 0
    let sa = 0
    let sbb = 0
    let count = 0
    for (let i = 0; i < s.n; i++) {
      const L = R.L[i]
      if (L < 0.3 || R.max[i] > 0.985) continue
      const da = R.a[i] - ca
      const db = R.b[i] - cb
      const d = Math.hypot(da, db)
      if (d > radius) continue
      // Brighter greys tell more about the light; the closest to grey count most.
      const w = (1 - d / radius) * (0.3 + L)
      const Y = 0.2126 * s.r[i] + 0.7152 * s.g[i] + 0.0722 * s.b[i] || 1e-6
      sr += (w * s.r[i]) / Y
      sg += (w * s.g[i]) / Y
      sb += (w * s.b[i]) / Y
      sa += w * R.a[i]
      sbb += w * R.b[i]
      sw += w
      count++
    }
    if (sw <= 0 || count < s.n * 0.004) return res
    ca = sa / sw
    cb = sbb / sw
    res = { r: sr / sw, g: sg / sw, b: sb / sw, a: ca, bb: cb, fraction: count / s.n }
  }
  return res
}

/** Measure a photo as shot. */
export function analyze(s: Samples): ColorAnalysis {
  const R = render(s, {})
  let logSum = 0
  for (let i = 0; i < s.n; i++) logSum += Math.log(Math.max(1e-4, 0.2126 * s.r[i] + 0.7152 * s.g[i] + 0.0722 * s.b[i]))
  const neutral = findNeutrals(s, R)
  const C = new Float32Array(s.n)
  for (let i = 0; i < s.n; i++) C[i] = Math.min(1, Math.hypot(R.a[i], R.b[i]) * 4)
  // Haze: how far the darkest channel of the darker half stays above black.
  const dark = new Float32Array(s.n)
  for (let i = 0; i < s.n; i++) dark[i] = linearToSrgb(Math.min(s.r[i], s.g[i], s.b[i]))
  const skin = measureSkin(R, skinWeights(s, R))
  return {
    p01: percentile(R.v, 0.01),
    p05: percentile(R.v, 0.05),
    p50: percentile(R.v, 0.5),
    p95: percentile(R.v, 0.95),
    p99: percentile(R.v, 0.99),
    key: Math.exp(logSum / s.n),
    clippedHighlights: fraction(R.max, (v) => v >= 0.995),
    crushedShadows: fraction(R.v, (v) => v <= 0.01),
    cast: neutral ? { a: neutral.a, b: neutral.bb, neutrals: neutral.fraction } : { a: 0, b: 0, neutrals: 0 },
    chroma: percentile(C, 0.5) / 4,
    haze: Math.min(1, Math.max(0, (percentile(dark, 0.02) - 0.04) / 0.25)),
    skin: skin && skin.fraction > 0.004 && skin.fraction < 0.5 ? { fraction: skin.fraction, L: skin.L, hueDeg: skin.hueDeg, chroma: skin.chroma } : undefined
  }
}

/** Temperature / tint that make a linear-RGB colour neutral (searched through the real engine). */
export function solveWhiteBalance(color: { r: number; g: number; b: number }): { temperature: number; tint: number } {
  // Measure at a mid grey so nothing clips while searching.
  const m = Math.max(color.r, color.g, color.b) || 1
  const rgb = { r: (color.r / m) * 0.4, g: (color.g / m) * 0.4, b: (color.b / m) * 0.4 }
  const out = new Float32Array(3)
  const lab = new Float32Array(3)
  const err = (t: number, ti: number) => {
    makeAdjuster({ temperature: t, tint: ti })(rgb.r, rgb.g, rgb.b, out)
    linearToOklab(out[0], out[1], out[2], lab)
    return lab[1] * lab[1] + lab[2] * lab[2]
  }
  let best = { t: 0, ti: 0, e: err(0, 0) }
  for (let t = -100; t <= 100; t += 10)
    for (let ti = -100; ti <= 100; ti += 10) {
      const e = err(t, ti)
      if (e < best.e) best = { t, ti, e }
    }
  for (const step of [4, 1, 0.25]) {
    const c = best
    for (let dt = -3; dt <= 3; dt++)
      for (let di = -3; di <= 3; di++) {
        const t = Math.max(-100, Math.min(100, c.t + dt * step))
        const ti = Math.max(-100, Math.min(100, c.ti + di * step))
        const e = err(t, ti)
        if (e < best.e) best = { t, ti, e }
      }
  }
  return { temperature: best.t, tint: best.ti }
}

/** Binary search a slider so that `measure` reaches `target` (measure must rise with the slider). */
function searchSlider(lo: number, hi: number, measure: (v: number) => number, target: number): number {
  for (let i = 0; i < 9; i++) {
    const mid = (lo + hi) / 2
    if (measure(mid) < target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

export interface AutoColorOptions {
  /** How much of a warm light's mood to keep (0 = fully neutral, 1 = untouched). Default 0.3. */
  keepWarmth?: number
  /** Where skin is (from Claude), to protect it precisely. Without boxes, skin is found by colour. */
  skin?: SkinRegion[]
}

export interface AutoColorResult {
  adjustments: Partial<Adjustments>
  analysis: ColorAnalysis
  /** Short plain notes on what was corrected, for the photographer. */
  notes: string[]
}

const r1 = (v: number) => Math.round(v)
const r2 = (v: number) => Math.round(v * 100) / 100

/** The full automatic correction from measurements alone (instant, free, works offline). */
export function autoColor(s: Samples, opts: AutoColorOptions = {}): AutoColorResult {
  const analysis = analyze(s)
  const notes: string[] = []
  const adj: Partial<Adjustments> = {}

  // 1. White balance.
  const R0 = render(s, {})
  const neutral = findNeutrals(s, R0)
  if (neutral && neutral.fraction > 0.01) {
    const full = solveWhiteBalance(neutral)
    const castStrength = Math.hypot(neutral.a, neutral.bb)
    // Ignore tiny casts (already right) and keep part of warm light's mood. Blue shade and
    // green / magenta casts are corrected almost fully: the eye never sees those in person.
    const amount = Math.min(1, Math.max(0, (castStrength - 0.003) / 0.005))
    if (amount > 0) {
      const keepWarm = opts.keepWarmth ?? 0.3
      const temperature = (full.temperature < 0 ? full.temperature * (1 - keepWarm) : full.temperature * 0.92) * amount
      const tint = full.tint * 0.95 * amount
      if (Math.abs(temperature) >= 2) adj.temperature = r1(temperature)
      if (Math.abs(tint) >= 2) adj.tint = r1(tint)
      const parts = []
      if ((adj.temperature ?? 0) <= -3) parts.push('a warm cast')
      if ((adj.temperature ?? 0) >= 3) parts.push('a blue cast')
      if ((adj.tint ?? 0) <= -3) parts.push('a magenta tint')
      if ((adj.tint ?? 0) >= 3) parts.push('a green tint')
      if (parts.length) notes.push(`removed ${parts.join(' and ')}`)
    }
  }

  // 2. Exposure from the key: aim for a normal key, but only partly, so low-key and high-key
  // scenes keep their character.
  const R1 = render(s, adj, false)
  let logSum = 0
  for (let i = 0; i < s.n; i++) logSum += Math.log(Math.max(1e-4, srgbToLinear(Math.min(1, R1.v[i]))))
  const key = Math.exp(logSum / s.n)
  let ev = Math.log2(0.16 / Math.max(0.005, key)) * 0.75
  // Don't brighten into clipping: limit by what is already near white.
  const p99 = percentile(R1.v, 0.99)
  if (ev > 0) ev = Math.min(ev, Math.max(0, Math.log2(1 / Math.max(0.05, srgbToLinear(p99))) + 0.6))
  ev = Math.max(-1.5, Math.min(1.8, ev))
  if (Math.abs(ev) >= 0.08) {
    adj.exposure = r2(ev)
    notes.push(ev > 0 ? 'brightened it' : 'brought the exposure down')
  }

  // 3. Highlights and shadows, as much as the photo needs. Bright detail that's still there is
  // brought back; areas already clipped to white can't be recovered, so they are left alone
  // rather than turned grey.
  let R = render(s, adj, false)
  const clip = fraction(R.max, (v) => v >= 0.99)
  const hi99 = percentile(R.v, 0.99)
  if (hi99 > 0.9) {
    adj.highlights = -r1(Math.min(60, (hi99 - 0.88) * 400))
    if (adj.highlights <= -8) notes.push('brought back highlight detail')
    else delete adj.highlights
  }
  const lo10 = percentile(R.v, 0.1)
  if (lo10 < 0.14) {
    adj.shadows = r1(Math.min(55, (0.14 - lo10) * 320))
    if (adj.shadows >= 8) notes.push('opened the shadows')
    else delete adj.shadows
  }

  // White and black points: fill the range without clipping.
  R = render(s, adj, false)
  const whiteTarget = 0.96
  const curWhite = percentile(R.v, 0.997)
  if (clip < 0.003 && Math.abs(curWhite - whiteTarget) > 0.015) {
    const w = searchSlider(-40, 35, (v) => percentile(render(s, { ...adj, whites: v }, false).v, 0.997), whiteTarget)
    if (Math.abs(w) >= 3) adj.whites = r1(w)
  }
  const blackTarget = 0.03
  R = render(s, adj, false)
  const curBlack = percentile(R.v, 0.003)
  if (Math.abs(curBlack - blackTarget) > 0.01) {
    const b = searchSlider(-50, 40, (v) => percentile(render(s, { ...adj, blacks: v }, false).v, 0.003), blackTarget)
    if (Math.abs(b) >= 3) adj.blacks = r1(b)
  }

  // 4. Contrast, dehaze, vibrance from how the photo measures now.
  R = render(s, adj, false)
  let mean = 0
  for (let i = 0; i < s.n; i++) mean += R.v[i]
  mean /= s.n
  let varSum = 0
  for (let i = 0; i < s.n; i++) varSum += (R.v[i] - mean) ** 2
  const sd = Math.sqrt(varSum / s.n)
  if (sd < 0.2) adj.contrast = r1(Math.min(22, (0.2 - sd) * 160 + 4))
  else if (sd > 0.3) adj.contrast = -r1(Math.min(12, (sd - 0.3) * 100))
  if (analysis.haze > 0.25) {
    adj.dehaze = r1(Math.min(25, analysis.haze * 30))
    notes.push('cut through the haze')
  }
  const C = analysis.chroma
  adj.vibrance = r1(C < 0.03 ? 16 : C < 0.06 ? 12 : C < 0.09 ? 7 : 3)
  if (!adj.contrast) delete adj.contrast

  // 5. Skin.
  const guarded = protectSkin(s, adj, opts.skin)
  if (guarded.note) notes.push(guarded.note)

  return { adjustments: clampAdjustments(guarded.adjustments), analysis, notes }
}

/** Natural skin (OKLab): hue 45-68° and chroma 0.035-0.11 across every skin tone. */
const SKIN_HUE_MIN = 45
const SKIN_HUE_MAX = 68
const SKIN_HUE_MID = 56
const SKIN_C_MIN = 0.035
const SKIN_C_MAX = 0.11

/**
 * Measures skin after the given adjustments and, if it falls outside the natural range, pulls it
 * back with the colour mixer's orange and red bands (which leave the rest of the photo alone).
 */
export function protectSkin(s: Samples, adjustments: Partial<Adjustments>, boxes?: SkinRegion[]): { adjustments: Partial<Adjustments>; note?: string; skin?: { hueDeg: number; chroma: number } } {
  const adj = { ...adjustments }
  const before = render(s, adj)
  const w = skinWeights(s, before, boxes?.length ? boxes : undefined)
  let skin = measureSkin(before, w)
  // Without Claude's boxes, colour alone finds skin; only trust a believable amount of it.
  if (!skin || (!boxes?.length && (skin.fraction < 0.004 || skin.fraction > 0.45))) return { adjustments: adj }
  let changed = false
  for (let iter = 0; iter < 4; iter++) {
    const R = render(s, adj)
    skin = measureSkin(R, w)
    if (!skin) break
    let hueErr = 0
    if (skin.hueDeg < SKIN_HUE_MIN) hueErr = skin.hueDeg - SKIN_HUE_MID
    else if (skin.hueDeg > SKIN_HUE_MAX) hueErr = skin.hueDeg - SKIN_HUE_MID
    let satErr = 0
    if (skin.chroma > SKIN_C_MAX) satErr = skin.chroma / SKIN_C_MAX - 1
    else if (skin.chroma < SKIN_C_MIN) satErr = skin.chroma / SKIN_C_MIN - 1
    if (!hueErr && !satErr) break
    changed = true
    // Hue: +100 orange hue ≈ +26° (0.45 rad); move most of the way back to the middle.
    if (hueErr) {
      const step = (-hueErr / 26) * 100 * 0.8
      adj.hueOrange = (adj.hueOrange ?? 0) + step
      adj.hueRed = (adj.hueRed ?? 0) + step * 0.5
    }
    if (satErr) {
      const step = -satErr * 100 * 0.9
      adj.satOrange = (adj.satOrange ?? 0) + step
      adj.satRed = (adj.satRed ?? 0) + step * 0.5
    }
    for (const k of ['hueOrange', 'hueRed', 'satOrange', 'satRed'] as const) {
      const r = ADJUSTMENT_RANGES[k]
      adj[k] = Math.round(Math.max(r.min * 0.5, Math.min(r.max * 0.5, adj[k] ?? 0)))
      if (!adj[k]) delete adj[k]
    }
  }
  const final = measureSkin(render(s, adj), w)
  return {
    adjustments: adj,
    note: changed ? 'kept skin tones natural' : undefined,
    skin: final ? { hueDeg: final.hueDeg, chroma: final.chroma } : undefined
  }
}

/** Highlights or shadows the given settings clip, as fractions of the photo. */
export function clipping(s: Samples, adjustments: Partial<Adjustments>): { highlights: number; shadows: number } {
  const R = render(s, adjustments, false)
  return { highlights: fraction(R.max, (v) => v >= 0.995), shadows: fraction(R.v, (v) => v <= 0.004) }
}

/** A short description of the measurements, for Claude. */
export function describeAnalysis(a: ColorAnalysis): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`
  const lines = [
    `Brightness percentiles (0-1, display): 1%=${a.p01.toFixed(2)}, 5%=${a.p05.toFixed(2)}, median=${a.p50.toFixed(2)}, 95%=${a.p95.toFixed(2)}, 99%=${a.p99.toFixed(2)}.`,
    `Clipped highlights: ${pct(a.clippedHighlights)}; crushed shadows: ${pct(a.crushedShadows)}.`,
    a.cast.neutrals > 0.01
      ? `Near-neutral pixels (${pct(a.cast.neutrals)} of the photo) have a cast of OKLab a=${a.cast.a.toFixed(3)} (negative green, positive magenta), b=${a.cast.b.toFixed(3)} (negative blue, positive yellow). Over 0.006 is a visible cast.`
      : 'Few near-neutral pixels, so the white balance measurement is weak; judge it by eye.',
    `Median colourfulness (OKLab chroma): ${a.chroma.toFixed(3)} (under 0.03 muted, over 0.09 very colourful). Haze: ${a.haze.toFixed(2)} (0-1).`,
    a.skin
      ? `Skin-coloured pixels: ${pct(a.skin.fraction)}, OKLab hue ${a.skin.hueDeg.toFixed(0)}° (natural skin is 45-68°, under 45 is too pink/red, over 68 too yellow/green), chroma ${a.skin.chroma.toFixed(3)} (natural 0.035-0.11).`
      : 'No clear skin found by colour.'
  ]
  return lines.join('\n')
}
