// Camera Raw / Lightroom XMP settings writer.
//
// Edits are stored as Camera Raw ("crs:") settings, the same format Lightroom Classic and
// Photoshop use for raw sidecars. Nothing here touches pixels: Adobe's raw engine renders
// these settings at full resolution, so quality is never lost.

import { COLOR_BANDS, HUE_ANGLE_KEYS, type Adjustments } from './types'

export interface CrsOptions {
  isRaw: boolean
  /** As-shot temperature for raw files, used to turn the relative Temperature slider into Kelvin. */
  asShotKelvin?: number
}

const round = (v: number, digits = 0): string => {
  const f = Math.pow(10, digits)
  const r = Math.round(v * f) / f
  return (r > 0 ? '+' : '') + r.toFixed(digits)
}

/**
 * Relative temperature (-100..+100) -> absolute Kelvin for raw files.
 * We shift in mireds (perceptually even): +100 = 100 mireds warmer.
 */
export function relativeToKelvin(asShotKelvin: number, relative: number): number {
  const mired = 1e6 / asShotKelvin
  const shifted = Math.max(20, mired - relative)
  return Math.round(Math.min(50000, Math.max(2000, 1e6 / shifted)))
}

const plain = (v: number): string => String(Math.round(v))

/** Colour mixer and colour grading sliders, by their Camera Raw setting names. */
export const COLOR_CRS: Array<[keyof Adjustments, string, 'signed' | 'plain' | 'blend']> = [
  ...COLOR_BANDS.flatMap((b): Array<[keyof Adjustments, string, 'signed']> => [
    [`hue${b}` as keyof Adjustments, `HueAdjustment${b}`, 'signed'],
    [`sat${b}` as keyof Adjustments, `SaturationAdjustment${b}`, 'signed'],
    [`lum${b}` as keyof Adjustments, `LuminanceAdjustment${b}`, 'signed']
  ]),
  ['gradeShadowHue', 'SplitToningShadowHue', 'plain'],
  ['gradeShadowSat', 'SplitToningShadowSaturation', 'plain'],
  ['gradeShadowLum', 'ColorGradeShadowLum', 'signed'],
  ['gradeMidHue', 'ColorGradeMidtoneHue', 'plain'],
  ['gradeMidSat', 'ColorGradeMidtoneSat', 'plain'],
  ['gradeMidLum', 'ColorGradeMidtoneLum', 'signed'],
  ['gradeHighHue', 'SplitToningHighlightHue', 'plain'],
  ['gradeHighSat', 'SplitToningHighlightSaturation', 'plain'],
  ['gradeHighLum', 'ColorGradeHighlightLum', 'signed'],
  ['gradeGlobalHue', 'ColorGradeGlobalHue', 'plain'],
  ['gradeGlobalSat', 'ColorGradeGlobalSat', 'plain'],
  ['gradeGlobalLum', 'ColorGradeGlobalLum', 'signed'],
  ['gradeBlending', 'ColorGradeBlending', 'blend'],
  ['gradeBalance', 'SplitToningBalance', 'signed']
]

/** Map our adjustment model onto Camera Raw setting names and values. */
export function toCrsSettings(a: Adjustments, opts: CrsOptions): Record<string, string> {
  const s: Record<string, string> = {
    ProcessVersion: '15.4',
    HasSettings: 'True',
    Exposure2012: round(a.exposure, 2),
    Contrast2012: round(a.contrast),
    Highlights2012: round(a.highlights),
    Shadows2012: round(a.shadows),
    Whites2012: round(a.whites),
    Blacks2012: round(a.blacks),
    Clarity2012: round(a.clarity),
    Dehaze: round(a.dehaze),
    Texture: round(a.texture),
    Vibrance: round(a.vibrance),
    Saturation: round(a.saturation),
    ParametricHighlights: round(a.curveHighlights ?? 0),
    ParametricLights: round(a.curveLights ?? 0),
    ParametricDarks: round(a.curveDarks ?? 0),
    ParametricShadows: round(a.curveShadows ?? 0),
    // Detail is relative to Camera Raw's defaults (raw files: sharpening 40, colour noise 25).
    Sharpness: round(Math.max(0, Math.min(150, (opts.isRaw ? 40 : 0) + (a.sharpening ?? 0)))),
    LuminanceSmoothing: round(Math.max(0, Math.min(100, a.noiseReduction ?? 0))),
    ColorNoiseReduction: round(Math.max(0, Math.min(100, (opts.isRaw ? 25 : 0) + (a.colorNoise ?? 0))))
  }
  for (const [k, name, kind] of COLOR_CRS) {
    const v = a[k] ?? 0
    s[name] = kind === 'signed' ? round(v) : kind === 'blend' ? plain(Math.max(0, Math.min(100, 50 + v))) : plain(((v % 360) + 360) % 360)
  }
  if (opts.isRaw) {
    if (a.temperature === 0 && a.tint === 0) {
      s.WhiteBalance = 'As Shot'
    } else {
      // Camera Raw needs absolute values for raw white balance.
      const asShot = opts.asShotKelvin ?? 5500
      s.WhiteBalance = 'Custom'
      s.Temperature = String(relativeToKelvin(asShot, a.temperature))
      s.Tint = round(Math.max(-150, Math.min(150, a.tint * 1.5)))
    }
  } else {
    s.IncrementalTemperature = round(a.temperature)
    s.IncrementalTint = round(a.tint)
  }
  return s
}

const XMP_HEADER = `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="AI Photo Editor">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`

const escapeAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Build a fresh XMP sidecar containing only our settings. */
export function buildXmp(settings: Record<string, string>): string {
  const attrs = Object.entries(settings)
    .map(([k, v]) => `   crs:${k}="${escapeAttr(v)}"`)
    .join('\n')
  return `${XMP_HEADER}
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
${attrs}>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`
}

/**
 * Merge our settings into an existing sidecar (e.g. one Lightroom wrote), keeping every
 * other setting the photographer already has (crop, profile, lens corrections, masks...).
 * Only works on attribute-style crs settings, which is what Lightroom and Camera Raw write.
 */
export function mergeXmp(existing: string, settings: Record<string, string>, remove: string[] = []): string {
  const descMatch = /<rdf:Description\b[^>]*xmlns:crs="http:\/\/ns\.adobe\.com\/camera-raw-settings\/1\.0\/"[^>]*?(\/?)>/s.exec(existing)
  if (!descMatch) {
    // No Camera Raw block: add one inside the existing RDF.
    const block = buildXmp(settings)
    const desc = /<rdf:Description[\s\S]*?<\/rdf:Description>/.exec(block)![0]
    if (existing.includes('</rdf:RDF>')) return existing.replace('</rdf:RDF>', `  ${desc}\n </rdf:RDF>`)
    return block
  }
  let tag = descMatch[0]
  for (const k of remove) {
    if (/^\w+$/.test(k) && !(k in settings)) tag = tag.replace(new RegExp(`\\s+crs:${k}="[^"]*"`), '')
  }
  for (const [k, v] of Object.entries(settings)) {
    const re = new RegExp(`\\scrs:${k}="[^"]*"`)
    const attr = ` crs:${k}="${escapeAttr(v)}"`
    if (re.test(tag)) tag = tag.replace(re, attr)
    else tag = tag.replace(/\s*(\/?)>$/, `\n   ${attr.trim()}$1>`)
  }
  // Switching to "As Shot" must drop stale absolute white balance values.
  if (settings.WhiteBalance === 'As Shot') tag = tag.replace(/\s+crs:(Temperature|Tint)="[^"]*"/g, '')
  return existing.slice(0, descMatch.index) + tag + existing.slice(descMatch.index + descMatch[0].length)
}

/** Colour grading zones: hue and saturation slider keys. */
export const GRADE_ZONES: Array<[keyof Adjustments, keyof Adjustments]> = [
  ['gradeShadowHue', 'gradeShadowSat'],
  ['gradeMidHue', 'gradeMidSat'],
  ['gradeHighHue', 'gradeHighSat'],
  ['gradeGlobalHue', 'gradeGlobalSat']
]

/** A grading wheel position as a vector (hue angle, saturation length). */
export const gradeVector = (hue: number, sat: number): [number, number] => [sat * Math.cos((hue * Math.PI) / 180), sat * Math.sin((hue * Math.PI) / 180)]
/** Back from a vector to hue (0..360) and saturation. */
export function gradeFromVector(x: number, y: number): { hue: number; sat: number } {
  const sat = Math.hypot(x, y)
  return { hue: sat < 1e-6 ? 0 : Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360), sat: Math.round(sat * 100) / 100 }
}

/**
 * Combine global adjustments with a pin's local adjustments (local adds on top). Colour grading
 * wheels add as vectors (hue = direction, saturation = length), the way two grades applied one
 * after the other look in the preview; a missing hue is 0 (red).
 */
export function stackAdjustments(base: Adjustments, extra: Partial<Adjustments>): Adjustments {
  const out = { ...base }
  for (const [k, v] of Object.entries(extra) as Array<[keyof Adjustments, number]>) {
    if (HUE_ANGLE_KEYS.includes(k) || GRADE_ZONES.some(([, s]) => s === k)) continue
    out[k] = (out[k] ?? 0) + v
  }
  for (const [h, s] of GRADE_ZONES) {
    if (!extra[s]) continue
    const [x1, y1] = gradeVector(base[h] ?? 0, base[s] ?? 0)
    const [x2, y2] = gradeVector(extra[h] ?? 0, extra[s] ?? 0)
    const g = gradeFromVector(x1 + x2, y1 + y2)
    out[h] = g.hue
    out[s] = g.sat
  }
  return out
}

/**
 * Read the Lightroom/Camera Raw values already in a sidecar, so a photo that was edited in
 * Lightroom starts from those values instead of being reset to zero.
 */
export function parseCrs(xml: string, opts: CrsOptions): Partial<Adjustments> {
  const get = (name: string): number | undefined => {
    const m = new RegExp(`crs:${name}="([^"]*)"`).exec(xml) ?? new RegExp(`<crs:${name}>([^<]*)</crs:${name}>`).exec(xml)
    if (!m) return undefined
    const v = Number(m[1])
    return Number.isFinite(v) ? v : undefined
  }
  const out: Partial<Adjustments> = {}
  const map: Array<[keyof Adjustments, string]> = [
    ['exposure', 'Exposure2012'],
    ['contrast', 'Contrast2012'],
    ['highlights', 'Highlights2012'],
    ['shadows', 'Shadows2012'],
    ['whites', 'Whites2012'],
    ['blacks', 'Blacks2012'],
    ['clarity', 'Clarity2012'],
    ['dehaze', 'Dehaze'],
    ['texture', 'Texture'],
    ['vibrance', 'Vibrance'],
    ['saturation', 'Saturation'],
    ['curveHighlights', 'ParametricHighlights'],
    ['curveLights', 'ParametricLights'],
    ['curveDarks', 'ParametricDarks'],
    ['curveShadows', 'ParametricShadows']
  ]
  for (const [k, n] of map) {
    const v = get(n)
    if (v !== undefined) out[k] = v
  }
  for (const [k, n, kind] of COLOR_CRS) {
    const v = get(n)
    if (v !== undefined) out[k] = kind === 'blend' ? v - 50 : v
  }
  const sharp = get('Sharpness')
  if (sharp !== undefined) out.sharpening = sharp - (opts.isRaw ? 40 : 0)
  const nr = get('LuminanceSmoothing')
  if (nr !== undefined) out.noiseReduction = nr
  const cn = get('ColorNoiseReduction')
  if (cn !== undefined) out.colorNoise = cn - (opts.isRaw ? 25 : 0)
  if (opts.isRaw) {
    const kelvin = get('Temperature')
    const wb = (/crs:WhiteBalance="([^"]*)"/.exec(xml) ?? /<crs:WhiteBalance>([^<]*)<\/crs:WhiteBalance>/.exec(xml))?.[1]
    if (kelvin && wb && wb !== 'As Shot') {
      const asShot = opts.asShotKelvin ?? 5500
      out.temperature = Math.round(1e6 / asShot - 1e6 / kelvin)
      const tint = get('Tint')
      if (tint !== undefined) out.tint = Math.round(tint / 1.5)
    }
  } else {
    const t = get('IncrementalTemperature')
    const ti = get('IncrementalTint')
    if (t !== undefined) out.temperature = t
    if (ti !== undefined) out.tint = ti
  }
  return out
}

/**
 * True when a file's Camera Raw settings are already baked into its pixels: a JPEG or TIFF that
 * Lightroom or Photoshop saved marks itself crs:AlreadyApplied="True". Camera Raw then ignores
 * every setting in the file and opens the pixels as they are, and its old settings must not be
 * read as slider values (they are already in the picture).
 */
export function alreadyApplied(xml: string): boolean {
  return /crs:AlreadyApplied\s*=\s*["']True["']|<crs:AlreadyApplied>\s*True\s*<\/crs:AlreadyApplied>/i.test(xml)
}

/** Main sliders checked after Camera Raw opens an export, with the range Camera Raw clamps them to. */
const CHECKED: Array<[string, number]> = [
  ['Exposure2012', 5],
  ['Contrast2012', 100],
  ['Highlights2012', 100],
  ['Shadows2012', 100],
  ['Whites2012', 100],
  ['Blacks2012', 100],
  ['Clarity2012', 100],
  ['Dehaze', 100],
  ['Texture', 100],
  ['Vibrance', 100],
  ['Saturation', 100]
]

/**
 * The non-zero main sliders of a render's settings, as Camera Raw should report them back once it
 * has applied them. Empty when nothing is changed (then there is nothing to check).
 */
export function expectedApplied(settings: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, max] of CHECKED) {
    const v = Number(settings[k])
    if (Number.isFinite(v) && v !== 0) out[k] = Math.max(-max, Math.min(max, v))
  }
  return out
}

/** Global sliders plus every enabled "whole photo" pin: what Camera Raw should apply everywhere. */
export function effectiveGlobal(edits: { global: Adjustments; points: Array<{ enabled: boolean; scope: string; adjustments: Partial<Adjustments> }> }): Adjustments {
  return edits.points
    .filter((p) => p.enabled && p.scope === 'global')
    .reduce((acc, p) => stackAdjustments(acc, p.adjustments), { ...edits.global })
}
