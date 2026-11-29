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
}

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
  texture: { min: -100, max: 100, step: 1, label: 'Texture' }
}

export const ADJUSTMENT_KEYS = Object.keys(ADJUSTMENT_RANGES) as AdjustmentKey[]

export const ZERO_ADJUSTMENTS: Adjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  dehaze: 0,
  texture: 0
}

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
  /** Feather radius as a fraction of the image's long edge. */
  feather: number
  enabled: boolean
  status: 'thinking' | 'applied' | 'error'
  error?: string
}

/** Everything we store about a photo's edits. Saved as `<photo>.aiedit.json` next to the photo. */
export interface PhotoEdits {
  version: 1
  global: Adjustments
  points: PointEdit[]
  updatedAt: string
}

export function emptyEdits(): PhotoEdits {
  return { version: 1, global: { ...ZERO_ADJUSTMENTS }, points: [], updatedAt: new Date().toISOString() }
}

export interface PhotoEntry {
  path: string
  name: string
  isRaw: boolean
  /** Whether a `.aiedit.json` sidecar exists. */
  edited: boolean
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
  pin: PointEdit
  global: Adjustments
}

export interface InterpretResult {
  scope: 'local' | 'global'
  adjustments: Partial<Adjustments>
  explanation: string
  /** True when the request cannot be done with tone/colour adjustments (e.g. "remove this person"). */
  needsGenerative: boolean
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
}

export interface ExportResult {
  ok: boolean
  files: string[]
  log: string
  error?: string
}

export interface Settings {
  hasApiKey: boolean
  model: string
  photoshopPath?: string
  exportDir?: string
}

export const RAW_EXTENSIONS = ['dng', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'orf', 'rw2', 'pef', 'srw', 'x3f', 'iiq', '3fr', 'erf', 'kdc', 'mrw', 'rwl']
export const BITMAP_EXTENSIONS = ['jpg', 'jpeg', 'tif', 'tiff', 'png', 'heic', 'psd']
export const SUPPORTED_EXTENSIONS = [...RAW_EXTENSIONS, ...BITMAP_EXTENSIONS]
