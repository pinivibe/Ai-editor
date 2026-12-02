import type { Geometry, LensFixes } from './geometry'
// Shared data model between main process, preload and renderer.

/** Slider values in Lightroom / Camera Raw units. */
export interface Adjustments {
  /** Stops, -5..+5 */
  exposure: number
  /** -100..+100 for every field below */
  contrast: number
  highlights: number
  shadows: number
  whites: number
  blacks: number
  /** Relative white balance shift, -100 (cooler) .. +100 (warmer) */
  temperature: number
  /** -100 (green) .. +100 (magenta) */
  tint: number
  vibrance: number
  saturation: number
  clarity: number
  dehaze: number
  texture: number
  /** Tone curve (Lightroom's parametric "region" curve), -100..+100 per region. */
  curveHighlights: number
  curveLights: number
  curveDarks: number
  curveShadows: number
  /** Detail: sharpening added to Camera Raw's default (raw 40), noise reduction, colour noise. */
  sharpening: number
  noiseReduction: number
  colorNoise: number
  /** Colour mixer (HSL), -100..+100 per colour band. */
  hueRed: number
  hueOrange: number
  hueYellow: number
  hueGreen: number
  hueAqua: number
  hueBlue: number
  huePurple: number
  hueMagenta: number
  satRed: number
  satOrange: number
  satYellow: number
  satGreen: number
  satAqua: number
  satBlue: number
  satPurple: number
  satMagenta: number
  lumRed: number
  lumOrange: number
  lumYellow: number
  lumGreen: number
  lumAqua: number
  lumBlue: number
  lumPurple: number
  lumMagenta: number
  /** Colour grading wheels: hue 0..360 (degrees), saturation 0..100, luminance -100..+100. */
  gradeShadowHue: number
  gradeShadowSat: number
  gradeShadowLum: number
  gradeMidHue: number
  gradeMidSat: number
  gradeMidLum: number
  gradeHighHue: number
  gradeHighSat: number
  gradeHighLum: number
  gradeGlobalHue: number
  gradeGlobalSat: number
  gradeGlobalLum: number
  /** Blending relative to Camera Raw's default 50 (-50..+50), and balance -100..+100. */
  gradeBlending: number
  gradeBalance: number
}

/** The eight colour bands of Lightroom's colour mixer, in hue order. */
export const COLOR_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'] as const
export type ColorBand = (typeof COLOR_BANDS)[number]

/** Default blend for new pins: wide enough that a local fix melts into the area around it. */
export const DEFAULT_BLEND = 0.04

export type AdjustmentKey = keyof Adjustments

export const ADJUSTMENT_RANGES: Record<AdjustmentKey, { min: number; max: number; step: number; label: string }> = {
  exposure: { min: -5, max: 5, step: 0.05, label: 'Exposure' },
  contrast: { min: -100, max: 100, step: 1, label: 'Contrast' },
  highlights: { min: -100, max: 100, step: 1, label: 'Highlights' },
  shadows: { min: -100, max: 100, step: 1, label: 'Shadows' },
  whites: { min: -100, max: 100, step: 1, label: 'Whites' },
  blacks: { min: -100, max: 100, step: 1, label: 'Blacks' },
  temperature: { min: -100, max: 100, step: 1, label: 'Temperature' },
  tint: { min: -100, max: 100, step: 1, label: 'Tint' },
  vibrance: { min: -100, max: 100, step: 1, label: 'Vibrance' },
  saturation: { min: -100, max: 100, step: 1, label: 'Saturation' },
  clarity: { min: -100, max: 100, step: 1, label: 'Clarity' },
  dehaze: { min: -100, max: 100, step: 1, label: 'Dehaze' },
  texture: { min: -100, max: 100, step: 1, label: 'Texture' },
  curveHighlights: { min: -100, max: 100, step: 1, label: 'Highlights' },
  curveLights: { min: -100, max: 100, step: 1, label: 'Lights' },
  curveDarks: { min: -100, max: 100, step: 1, label: 'Darks' },
  curveShadows: { min: -100, max: 100, step: 1, label: 'Shadows' },
  sharpening: { min: -40, max: 110, step: 1, label: 'Sharpening' },
  noiseReduction: { min: 0, max: 100, step: 1, label: 'Noise reduction' },
  colorNoise: { min: -25, max: 75, step: 1, label: 'Colour noise' },
  hueRed: { min: -100, max: 100, step: 1, label: 'Red' },
  hueOrange: { min: -100, max: 100, step: 1, label: 'Orange' },
  hueYellow: { min: -100, max: 100, step: 1, label: 'Yellow' },
  hueGreen: { min: -100, max: 100, step: 1, label: 'Green' },
  hueAqua: { min: -100, max: 100, step: 1, label: 'Aqua' },
  hueBlue: { min: -100, max: 100, step: 1, label: 'Blue' },
  huePurple: { min: -100, max: 100, step: 1, label: 'Purple' },
  hueMagenta: { min: -100, max: 100, step: 1, label: 'Magenta' },
  satRed: { min: -100, max: 100, step: 1, label: 'Red' },
  satOrange: { min: -100, max: 100, step: 1, label: 'Orange' },
  satYellow: { min: -100, max: 100, step: 1, label: 'Yellow' },
  satGreen: { min: -100, max: 100, step: 1, label: 'Green' },
  satAqua: { min: -100, max: 100, step: 1, label: 'Aqua' },
  satBlue: { min: -100, max: 100, step: 1, label: 'Blue' },
  satPurple: { min: -100, max: 100, step: 1, label: 'Purple' },
  satMagenta: { min: -100, max: 100, step: 1, label: 'Magenta' },
  lumRed: { min: -100, max: 100, step: 1, label: 'Red' },
  lumOrange: { min: -100, max: 100, step: 1, label: 'Orange' },
  lumYellow: { min: -100, max: 100, step: 1, label: 'Yellow' },
  lumGreen: { min: -100, max: 100, step: 1, label: 'Green' },
  lumAqua: { min: -100, max: 100, step: 1, label: 'Aqua' },
  lumBlue: { min: -100, max: 100, step: 1, label: 'Blue' },
  lumPurple: { min: -100, max: 100, step: 1, label: 'Purple' },
  lumMagenta: { min: -100, max: 100, step: 1, label: 'Magenta' },
  gradeShadowHue: { min: 0, max: 360, step: 1, label: 'Shadows hue' },
  gradeShadowSat: { min: 0, max: 100, step: 1, label: 'Shadows saturation' },
  gradeShadowLum: { min: -100, max: 100, step: 1, label: 'Shadows luminance' },
  gradeMidHue: { min: 0, max: 360, step: 1, label: 'Midtones hue' },
  gradeMidSat: { min: 0, max: 100, step: 1, label: 'Midtones saturation' },
  gradeMidLum: { min: -100, max: 100, step: 1, label: 'Midtones luminance' },
  gradeHighHue: { min: 0, max: 360, step: 1, label: 'Highlights hue' },
  gradeHighSat: { min: 0, max: 100, step: 1, label: 'Highlights saturation' },
  gradeHighLum: { min: -100, max: 100, step: 1, label: 'Highlights luminance' },
  gradeGlobalHue: { min: 0, max: 360, step: 1, label: 'Global hue' },
  gradeGlobalSat: { min: 0, max: 100, step: 1, label: 'Global saturation' },
  gradeGlobalLum: { min: -100, max: 100, step: 1, label: 'Global luminance' },
  gradeBlending: { min: -50, max: 50, step: 1, label: 'Blending' },
  gradeBalance: { min: -100, max: 100, step: 1, label: 'Balance' }
}

export const ADJUSTMENT_KEYS = Object.keys(ADJUSTMENT_RANGES) as AdjustmentKey[]

export const ZERO_ADJUSTMENTS: Adjustments = Object.fromEntries(ADJUSTMENT_KEYS.map((k) => [k, 0])) as unknown as Adjustments

/** Colour grading hue keys: angles, not amounts (they don't add up when edits stack). */
export const HUE_ANGLE_KEYS: AdjustmentKey[] = ['gradeShadowHue', 'gradeMidHue', 'gradeHighHue', 'gradeGlobalHue']

export function clampAdjustments(a: Partial<Adjustments>): Partial<Adjustments> {
  const out: Partial<Adjustments> = {}
  for (const k of ADJUSTMENT_KEYS) {
    const v = a[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    const r = ADJUSTMENT_RANGES[k]
    out[k] = Math.min(r.max, Math.max(r.min, v))
  }
  return out
}

/** One message in a pin's conversation. */
export interface PinMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

/**
 * How a pin's selection was made, beyond a single click (Claude picks this from the comment):
 * object = the clicked thing with extra include / exclude points; people = whole people or
 * subjects at the include points; background = everything except them; zone = a surface such
 * as the sky grown from the click inside `box`.
 */
export interface SelectionSpec {
  kind: 'object' | 'people' | 'background' | 'zone'
  include: Array<[number, number]>
  exclude: Array<[number, number]>
  box?: [number, number, number, number]
}

/** A comment pinned to a point on the photo, like an artifact comment. */
export interface PointEdit {
  id: string
  /** Normalised coordinates (0..1) of the click on the photo. */
  x: number
  y: number
  /** Whether the AI decided this edit applies to the masked region or the whole photo. */
  scope: 'local' | 'global'
  /** Conversation on this pin (user comments + AI explanations). */
  thread: PinMessage[]
  /** Adjustments the AI chose for this pin (user can nudge with sliders). */
  adjustments: Partial<Adjustments>
  /** Grayscale PNG mask (data URL) at preview resolution, white = selected. */
  maskPng?: string
  /** How the selection was made, when not from the click alone (see SelectionSpec). */
  selection?: SelectionSpec
  /** Set once the selection was changed by hand (brush, add, subtract, invert). */
  maskEdited?: boolean
  /** The selection was painted with the brush before commenting: it is exactly the area to change. */
  painted?: boolean
  /**
   * How far the edit blends out into its surroundings, as a fraction of the image's long edge
   * (full strength inside the selection, fading to nothing over this distance; see blendMask).
   */
  feather: number
  enabled: boolean
  status: 'thinking' | 'applied' | 'error'
  error?: string
  /** Adding or removing something (see GenerativeRequest). Stored as its own full-res layer. */
  gen?: GenerativeEdit
  /** Created by "Suggest fixes". */
  suggested?: boolean
  /** Set on a local edit pasted from another photo ("<photo>#<pin id>"), so pasting again replaces it. */
  copiedFrom?: string
}

/**
 * Adding, removing or replacing something realistically. An image model paints a crop around
 * the click; the result is composited back only inside the area, as its own full-res layer.
 * - "remove": the selected thing is erased and filled with its surroundings.
 * - "paint": something is added at the click, or the selected thing is replaced.
 */
export interface GenerativeRequest {
  kind: 'remove' | 'paint'
  /** Short description of the change, for layer names. */
  description: string
  /** "paint": what the image model should paint into the area, written for an image generator. */
  prompt?: string
  /**
   * "paint": object = repaint the thing the click selected; area = a round area at the click;
   * region = a whole zone (sky, water, wall) grown from the click inside `box`;
   * background = everything except the people/subjects at `keep`.
   */
  target?: 'object' | 'area' | 'region' | 'background'
  /** "background": points (0-1) on each person or thing to keep untouched. */
  keep?: Array<[number, number]>
  /** "region": the zone as [left, top, right, bottom], fractions of the photo. */
  box?: [number, number, number, number]
  /** "paint" with target "area": diameter of the area as a fraction of the long edge. */
  size?: number
}

export interface GenerativeEdit extends GenerativeRequest {
  status: 'working' | 'ready' | 'error'
  /** Full-resolution PNG (transparent outside the change), saved in edited/.aiedit/gen. */
  file?: string
  /** Whole-photo look (effective global sliders) baked into the painted patch. */
  baked?: Adjustments
  /** Local pins' slider values baked into the patch, by pin id (painted from the adjusted photo). */
  bakedLocal?: Record<string, Partial<Adjustments>>
  error?: string
}

/** Everything we store about a photo's edits. Saved as `<photo>.aiedit.json` next to the photo. */
export interface PhotoEdits {
  version: 1
  global: Adjustments
  points: PointEdit[]
  updatedAt: string
  /** Extra Camera Raw settings from an applied template or Lightroom preset (see StyleTemplate.crs). */
  crs?: Record<string, string>
  /** Every extra setting a template has written, so a later template can take it back out. */
  crsHistory?: string[]
  /** The look (template) last applied, with the sliders from before it, so it can be removed in one click. */
  look?: { id: string; name: string; before: Adjustments }
  /** Crop and straighten, applied last at export (see shared/geometry). */
  geometry?: Geometry
  /** Lens corrections, applied by Camera Raw at export. */
  lens?: LensFixes
  /** Set once pins use blend edges (older files had tight default edges, converted on load). */
  blend?: boolean
}

export function emptyEdits(): PhotoEdits {
  return { version: 1, global: { ...ZERO_ADJUSTMENTS }, points: [], updatedAt: new Date().toISOString(), blend: true }
}

export interface PhotoEntry {
  path: string
  name: string
  isRaw: boolean
  /** Whether a `.aiedit.json` sidecar exists. */
  edited: boolean
  /** Virtual copy number (0 or missing for the master photo). */
  copy?: number
  /** Culling: 0-5 stars. */
  stars?: number
  flag?: CullFlag
  /** Set when the stars/flag came from AI culling and nobody changed them since. */
  cullReason?: string
  /** Problems culling found (eyes closed, blurry...). */
  cullIssues?: CullIssue[]
  /** Photos taken as one burst share a number; the best of each burst is marked. */
  burst?: number
  bestOfBurst?: boolean
}

export const CULL_ISSUES = ['eyes-closed', 'blurry', 'missed-focus', 'looking-away', 'awkward-expression', 'too-dark', 'too-bright', 'crooked', 'cut-off'] as const
export type CullIssue = (typeof CULL_ISSUES)[number]
export const CULL_ISSUE_LABEL: Record<CullIssue, string> = {
  'eyes-closed': 'Eyes closed',
  blurry: 'Blurry',
  'missed-focus': 'Missed focus',
  'looking-away': 'Looking away',
  'awkward-expression': 'Awkward expression',
  'too-dark': 'Too dark',
  'too-bright': 'Too bright',
  crooked: 'Crooked',
  'cut-off': 'Cut off'
}

export type CullFlag = 'pick' | 'reject'

export interface CullMark {
  stars?: number
  flag?: CullFlag
  reason?: string
  issues?: CullIssue[]
  burst?: number
  best?: boolean
}

export interface PreviewInfo {
  /** URL the renderer can load (custom `aiphoto://` protocol). */
  url: string
  width: number
  height: number
  /** Full-resolution dimensions of the original, when known. */
  fullWidth?: number
  fullHeight?: number
  /** As-shot colour temperature in Kelvin for raw files, when the camera records it. */
  asShotKelvin?: number
}

export interface InterpretRequest {
  photoPath: string
  /** JPEG data URL of the current preview (downscaled). */
  previewJpeg: string
  /** JPEG data URL showing the mask highlighted on the photo, if a mask exists. */
  maskOverlayJpeg?: string
  /** Fraction of the photo the pin's current selection covers. */
  selectionCoverage?: number
  pin: PointEdit
  global: Adjustments
}

export interface InterpretResult {
  /** A better selection for this pin than the click's, when Claude sees one is needed. */
  selection?: SelectionSpec
  scope: 'local' | 'global'
  adjustments: Partial<Adjustments>
  explanation: string
  /** True when the request cannot be done with tone/colour adjustments (e.g. "remove this person"). */
  needsGenerative: boolean
  /** Set when the request needs generated content (adding, removing or replacing something). */
  generative?: GenerativeRequest
}

/** Auto colour's colourist pass (Claude), after the measured correction (shared/autoColor). */
export interface AutoCorrectRequest {
  /** JPEG data URL of the photo as shot. */
  asShotJpeg: string
  /** JPEG data URL after the measured auto correction. */
  measuredJpeg?: string
  /** The measured correction's slider values. */
  measured?: Partial<Adjustments>
  /** Plain-text measurements (shared/autoColor describeAnalysis). */
  measurements?: string
  photoPath?: string
}

export interface AutoCorrectResult {
  adjustments: Partial<Adjustments>
  explanation: string
  /** Faces / skin, [left, top, right, bottom] fractions. */
  skinBoxes: Array<[number, number, number, number]>
}

/** A realistic add/replace done by an image model, on a crop around the click. */
export interface PaintRequest {
  /** PNG data URL of the crop (sides divisible by 16). */
  imagePng: string
  /** PNG data URL, same size; transparent = area to paint, opaque = keep. */
  maskPng: string
  prompt: string
  width: number
  height: number
  /** For cost tracking. */
  photoPath?: string
}

export interface PaintResult {
  ok: boolean
  /** PNG data URL, same aspect as the crop. */
  png?: string
  error?: string
}


export interface ExportRequest {
  photoPath: string
  edits: PhotoEdits
  outputDir: string
  formats: Array<'psd' | 'tiff' | 'jpeg'>
  /**
   * Masked layers to stack over the base render, bottom to top. Each layer is rendered with
   * the global settings plus every listed pin's adjustments (see shared/layers.ts).
   */
  layers: Array<{ pinIds: string[]; maskPng: string; name: string }>
  /** Generated content (full-res transparent PNGs), stacked on top in pin order. */
  genLayers?: Array<{ file: string; name: string }>
}

export interface ExportResult {
  ok: boolean
  files: string[]
  log: string
  error?: string
}

export interface Settings {
  hasApiKey: boolean
  hasOpenAiKey: boolean
  model: string
  photoshopPath?: string
  exportDir?: string
}

export const RAW_EXTENSIONS = ['dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', 'iiq', '3fr', 'erf', 'kdc', 'mrw', 'rwl']
export const BITMAP_EXTENSIONS = ['jpg', 'jpeg', 'tif', 'tiff', 'png', 'heic']
export const SUPPORTED_EXTENSIONS = [...RAW_EXTENSIONS, ...BITMAP_EXTENSIONS]
