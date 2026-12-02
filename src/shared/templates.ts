// Style templates: a look (whole-photo slider values) saved once and applied to other photos.
// Made from your own edits, learned from many edited photos, or imported from someone else
// (an AI Photo Editor template file or a Lightroom / Camera Raw .xmp preset).

import { ADJUSTMENT_KEYS, ADJUSTMENT_RANGES, clampAdjustments, type Adjustments } from './types'
import { COLOR_CRS, GRADE_ZONES, effectiveGlobal, gradeFromVector, gradeVector, parseCrs } from './xmp'

export interface StyleTemplate {
  id: string
  name: string
  /** Slider values the template sets. Keys it leaves out keep the photo's current values. */
  adjustments: Partial<Adjustments>
  /**
   * Other Camera Raw settings from a Lightroom preset (colour mixer, tone curve points, colour
   * grading, grain, profile...). The editor has no sliders for them, but they go into the
   * full-quality Camera Raw render, so the exported file gets the preset's real look.
   */
  crs?: Record<string, string>
  source: 'mine' | 'learned' | 'imported'
  /** For learned templates: how many photos it was learned from. */
  learnedFrom?: number
  createdAt: string
}

/** File format for sharing a template. */
export interface TemplateFile {
  kind: 'ai-photo-editor-template'
  version: 1
  name: string
  adjustments: Partial<Adjustments>
  crs?: Record<string, string>
}

/** The typical look across several edits: the median of each slider. */
export function learnStyle(looks: Adjustments[]): Partial<Adjustments> {
  const out: Partial<Adjustments> = {}
  if (!looks.length) return out
  for (const k of ADJUSTMENT_KEYS) {
    const v = looks.map((l) => l[k] ?? 0).sort((a, b) => a - b)
    const m = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2
    out[k] = k === 'exposure' ? Math.round(m * 100) / 100 : Math.round(m)
  }
  return out
}

/**
 * The whole-photo sliders that make a photo's look match a template. Templates hold the look
 * you see (sliders plus any "whole photo" AI pins), so those pins, which stay on the photo, are
 * subtracted: applying a template saved from this photo leaves it unchanged.
 */
export function applyTemplate(
  edits: Parameters<typeof effectiveGlobal>[0],
  t: Pick<StyleTemplate, 'adjustments'>
): { global: Adjustments; unreachable: Array<keyof Adjustments> } {
  const effective = effectiveGlobal(edits)
  const target = clampAdjustments(t.adjustments)
  const out = { ...edits.global }
  const unreachable: Array<keyof Adjustments> = []
  for (const k of Object.keys(target) as Array<keyof Adjustments>) {
    // Grading wheels are handled below as vectors.
    if (GRADE_ZONES.some(([h, sat]) => h === k || sat === k)) continue
    const fromPins = (effective[k] ?? 0) - (edits.global[k] ?? 0)
    out[k] = (target[k] ?? 0) - fromPins
    const r = ADJUSTMENT_RANGES[k]
    // A whole-photo pin pulling hard the other way can need more than the slider allows.
    if (out[k] < r.min - 1e-6 || out[k] > r.max + 1e-6) unreachable.push(k)
  }
  // Grading: the template's wheel minus what whole-photo pins add (wheels add as vectors).
  for (const [h, sat] of GRADE_ZONES) {
    if (target[h] === undefined && target[sat] === undefined) continue
    const [tx, ty] = gradeVector(target[h] ?? effective[h] ?? 0, target[sat] ?? effective[sat] ?? 0)
    const [ex, ey] = gradeVector(effective[h] ?? 0, effective[sat] ?? 0)
    const [gx, gy] = gradeVector(edits.global[h] ?? 0, edits.global[sat] ?? 0)
    const g = gradeFromVector(tx - (ex - gx), ty - (ey - gy))
    out[h] = g.hue
    out[sat] = g.sat
    if (g.sat > ADJUSTMENT_RANGES[sat].max + 1e-6) unreachable.push(sat)
  }
  return { global: { ...out, ...clampAdjustments(out) }, unreachable }
}

// Camera Raw settings the editor manages itself (from its sliders), and preset bookkeeping that
// isn't part of a look. Everything else in a preset is passed through to Camera Raw.
const MANAGED = new Set([
  'Exposure2012', 'Contrast2012', 'Highlights2012', 'Shadows2012', 'Whites2012', 'Blacks2012', 'Clarity2012', 'Dehaze', 'Texture',
  'Vibrance', 'Saturation', 'ParametricHighlights', 'ParametricLights', 'ParametricDarks', 'ParametricShadows', 'Sharpness', 'LuminanceSmoothing', 'ColorNoiseReduction', 'Temperature', 'Tint', 'IncrementalTemperature', 'IncrementalTint', 'WhiteBalance', 'ProcessVersion',
  'HasSettings', 'HasCrop', 'CropTop', 'CropLeft', 'CropBottom', 'CropRight', 'CropAngle', 'CropConstrainToWarp', 'AlreadyApplied',
  ...COLOR_CRS.map(([, name]) => name)
])

/**
 * Colour mixer and colour grading used to be passed through as extra Camera Raw settings; they
 * now have sliders. Moves them from `crs` into the slider values (a slider already set wins).
 */
export function liftColorSettings<T extends { crs?: Record<string, string> }>(item: T, adjustments: Partial<Adjustments>): { item: T; adjustments: Partial<Adjustments> } {
  const crs = item.crs
  if (!crs || !COLOR_CRS.some(([, n]) => n in crs)) return { item, adjustments }
  const xml = COLOR_CRS.filter(([, n]) => n in crs)
    .map(([, n]) => `crs:${n}="${String(crs[n]).replace(/"/g, '')}"`)
    .join(' ')
  const lifted = parseCrs(xml, { isRaw: false })
  const next = { ...adjustments }
  for (const [k, v] of Object.entries(lifted) as Array<[keyof Adjustments, number]>) if (!next[k]) next[k] = v
  const rest = { ...crs }
  for (const [, n] of COLOR_CRS) delete rest[n]
  return { item: { ...item, crs: Object.keys(rest).length ? rest : undefined }, adjustments: clampAdjustments(next) }
}
const META = /^(PresetType|Cluster|UUID|Supports\w*|RequiresRGBTables|ShowIn\w*|CameraModelRestriction|Copyright|ContactInfo|Version|CompatibleVersion|Name|Group|Description|PresetName|SortName|RawFileName|Orientation)$/

/** Keep only the look settings worth passing to Camera Raw (simple, safe values). */
export function lookExtras(settings: Record<string, string>): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(settings)) {
    if (!/^\w{1,64}$/.test(k) || MANAGED.has(k) || META.test(k) || typeof v !== 'string') continue
    // Colour lookup tables (film looks) are large encoded strings, kept only with the reference
    // that uses them.
    if (/^Table_[0-9A-F]{32}$/.test(k)) {
      if (v.length <= 4_000_000) out[k] = v
      continue
    }
    if (v.length > 200 || /[<>]/.test(v)) continue
    out[k] = v
  }
  if (out.RGBTable && !out[`Table_${out.RGBTable}`]) delete out.RGBTable
  for (const k of Object.keys(out)) {
    if (k.startsWith('Table_') && !Object.values(out).includes(k.slice(6))) delete out[k]
  }
  return Object.keys(out).length ? out : undefined
}

/** Slider values from Camera Raw settings (relative white balance where the preset has it). */
function adjustmentsFrom(settings: Record<string, string>): Partial<Adjustments> {
  const xml = Object.entries(settings)
    .map(([k, v]) => `crs:${k}="${v.replace(/"/g, '')}"`)
    .join(' ')
  // Presets for JPEGs use relative white balance; raw presets an absolute Kelvin value, which is
  // turned into a relative shift from daylight.
  const adjustments = parseCrs(xml, { isRaw: false })
  if (adjustments.temperature === undefined) {
    const raw = parseCrs(xml, { isRaw: true, asShotKelvin: 5500 })
    if (raw.temperature !== undefined) adjustments.temperature = raw.temperature
    if (raw.tint !== undefined) adjustments.tint = raw.tint
  }
  // Looks are mostly made for raw files: detail is relative to the raw defaults, and a preset
  // that just carries the default values changes nothing.
  const raw = parseCrs(xml, { isRaw: true, asShotKelvin: 5500 })
  for (const k of ['sharpening', 'colorNoise'] as const) {
    if (raw[k] !== undefined && raw[k] !== 0) adjustments[k] = raw[k]
    else delete adjustments[k]
  }
  if (!adjustments.noiseReduction) delete adjustments.noiseReduction
  return clampAdjustments(adjustments)
}

const decodeXml = (v: string): string =>
  v.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
    if (named[e.toLowerCase()]) return named[e.toLowerCase()]
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(code) ? String.fromCodePoint(code) : m
  })

/** The simple crs:* attributes on an XMP preset's main description (nested parts are skipped). */
function xmpSettings(xml: string): Record<string, string> {
  const start = xml.search(/<rdf:Description\b/)
  if (start < 0) return {}
  const end = xml.indexOf('>', start)
  const tag = xml.slice(start, end < 0 ? undefined : end)
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(/crs:(\w+)="([^"]*)"/g)) out[m[1]] = decodeXml(m[2])
  // Some presets write settings as elements: <crs:Exposure2012>+0.5</crs:Exposure2012>
  for (const m of xml.matchAll(/<crs:(\w+)>([^<]*)<\/crs:\1>/g)) if (!(m[1] in out)) out[m[1]] = decodeXml(m[2].trim())
  return out
}

/** The simple values in an older Lightroom .lrtemplate preset's `settings = { ... }` table. */
function lrtemplateSettings(text: string): { settings: Record<string, string>; title?: string } {
  const at = text.search(/\bsettings\s*=\s*\{/)
  if (at < 0) return { settings: {} }
  const out: Record<string, string> = {}
  let depth = 0
  let i = text.indexOf('{', at)
  const body: string[] = []
  for (; i < text.length; i++) {
    const c = text[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) break
    }
    body.push(depth === 1 ? c : c === '\n' ? '\n' : ' ')
  }
  // Only top-level entries of the settings table (nested tables were blanked out above).
  for (const m of body.join('').matchAll(/^\s*(\w+)\s*=\s*("([^"]*)"|true|false|[-+]?\d+(?:\.\d+)?)\s*,?\s*$/gm)) {
    const v = m[3] !== undefined ? m[3] : m[2] === 'true' ? 'True' : m[2] === 'false' ? 'False' : m[2]
    out[m[1]] = v
  }
  const title = /\btitle\s*=\s*"([^"]*)"/.exec(text)?.[1]
  return { settings: out, title }
}

/** Read a shared template: our own file format, a Lightroom / Camera Raw .xmp preset, or an older Lightroom .lrtemplate. */
export function parseTemplateFile(
  text: string,
  fileName: string
): { name: string; adjustments: Partial<Adjustments>; crs?: Record<string, string> } {
  const base = fileName.replace(/\.[^.]+$/, '')
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed) as Partial<TemplateFile>
    // Files from older versions keep colour mixer / grading in `crs`; they are sliders now.
    const lifted = liftColorSettings({ crs: j.crs && typeof j.crs === 'object' ? j.crs : undefined }, j.adjustments ?? {})
    const adjustments = clampAdjustments(lifted.adjustments)
    const crs = lifted.item.crs ? lookExtras(lifted.item.crs) : undefined
    if (!Object.keys(adjustments).length && !crs) throw new Error('This template has no settings.')
    return { name: typeof j.name === 'string' && j.name.trim() ? j.name.trim().slice(0, 80) : base, adjustments, crs }
  }
  let settings: Record<string, string>
  let name: string
  if (/\bsettings\s*=\s*\{/.test(trimmed) && !/crs:/.test(trimmed)) {
    // .lrtemplate titles are often copied between presets, so the file name is used instead.
    settings = lrtemplateSettings(trimmed).settings
    name = base
  } else if (/crs:|camera-raw-settings/i.test(trimmed)) {
    settings = xmpSettings(trimmed)
    name =
      /<crs:Name>\s*<rdf:Alt>\s*<rdf:li[^>]*>([^<]+)<\/rdf:li>/.exec(trimmed)?.[1] ??
      /crs:PresetName="([^"]+)"/.exec(trimmed)?.[1] ??
      /crs:Name="([^"]+)"/.exec(trimmed)?.[1] ??
      base
  } else {
    throw new Error('Not a template or Lightroom preset.')
  }
  const adjustments = adjustmentsFrom(settings)
  const crs = lookExtras(settings)
  if (!Object.keys(adjustments).length && !crs) throw new Error('This preset has no settings the editor can use.')
  return { name: name.trim().slice(0, 80), adjustments, crs }
}

export function toTemplateFile(t: StyleTemplate): TemplateFile {
  return { kind: 'ai-photo-editor-template', version: 1, name: t.name, adjustments: t.adjustments, crs: t.crs }
}
