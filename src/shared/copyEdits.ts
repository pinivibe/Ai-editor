// Copying a photo's edits to other photos: the next one, a selection, or the whole gallery.
//
// Edits are copied in groups, like Lightroom's Copy Settings dialog. By default only the
// whole-photo look travels (light, colour, presence, curve, detail, preset, lens). Local masked
// edits and crop are opt-in, and AI generative edits never travel: they were painted for one
// photo's pixels.
//
// The copy holds the source photo's *effective* values (sliders plus any whole-photo comment
// edits), and pasting solves for the target's sliders so the target ends up with the same look,
// even when the target has its own whole-photo comment edits pulling the other way.

import { ADJUSTMENT_RANGES, COLOR_BANDS, clampAdjustments, type AdjustmentKey, type Adjustments, type PhotoEdits, type PointEdit } from './types'
import { effectiveGlobal } from './xmp'
import type { CropRect, Geometry, LensFixes } from './geometry'

export type CopyGroup = 'light' | 'color' | 'presence' | 'curve' | 'detail' | 'look' | 'lens' | 'crop' | 'local'

export interface CopyGroupInfo {
  id: CopyGroup
  label: string
  hint: string
  /** On unless the photographer turns it on: the whole-photo look. */
  byDefault: boolean
}

export const COPY_GROUPS: CopyGroupInfo[] = [
  { id: 'light', label: 'Light', hint: 'Exposure, contrast, highlights, shadows, whites, blacks', byDefault: true },
  { id: 'color', label: 'Colour', hint: 'White balance, vibrance, saturation, colour mixer, colour grading', byDefault: true },
  { id: 'presence', label: 'Presence', hint: 'Clarity, dehaze, texture', byDefault: true },
  { id: 'curve', label: 'Tone curve', hint: 'Highlights, lights, darks, shadows', byDefault: true },
  { id: 'detail', label: 'Detail', hint: 'Sharpening, noise reduction', byDefault: true },
  { id: 'look', label: 'Look and preset', hint: 'The style template or Lightroom preset, with its grading', byDefault: true },
  { id: 'lens', label: 'Lens corrections', hint: 'Profile, distortion, vignetting', byDefault: true },
  { id: 'local', label: 'Local edits', hint: 'Masked comment edits (same framing works best)', byDefault: false },
  { id: 'crop', label: 'Crop and straighten', hint: 'Same aspect ratio and angle', byDefault: false }
]

export const DEFAULT_COPY_GROUPS: CopyGroup[] = COPY_GROUPS.filter((g) => g.byDefault).map((g) => g.id)

export const GROUP_KEYS: Partial<Record<CopyGroup, AdjustmentKey[]>> = {
  light: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'],
  color: [
    'temperature',
    'tint',
    'vibrance',
    'saturation',
    // Colour mixer and colour grading travel with colour, so a look copies whole.
    ...COLOR_BANDS.flatMap((b) => [`hue${b}`, `sat${b}`, `lum${b}`] as AdjustmentKey[]),
    ...(['Shadow', 'Mid', 'High', 'Global'] as const).flatMap((r) => [`grade${r}Hue`, `grade${r}Sat`, `grade${r}Lum`] as AdjustmentKey[]),
    'gradeBlending',
    'gradeBalance'
  ],
  presence: ['clarity', 'dehaze', 'texture'],
  curve: ['curveHighlights', 'curveLights', 'curveDarks', 'curveShadows'],
  detail: ['sharpening', 'noiseReduction', 'colorNoise']
}

export interface CopiedEdits {
  /** Display name of the photo the edits came from. */
  from: string
  fromPath: string
  groups: CopyGroup[]
  /** Effective whole-photo values for the copied slider groups. */
  values: Partial<Adjustments>
  crs?: Record<string, string>
  look?: PhotoEdits['look']
  lens?: LensFixes
  geometry?: Geometry
  /** Local masked edits (never generative or retouch layers). */
  locals?: PointEdit[]
}

/** A local edit that can travel to another photo: masked sliders, not painted pixels. */
export const isCopyableLocal = (p: PointEdit) => p.scope === 'local' && !p.gen && p.status === 'applied'

/** Keep known groups only, in display order. */
export function normalizeGroups(groups: readonly string[] | null | undefined): CopyGroup[] {
  if (!Array.isArray(groups)) return [...DEFAULT_COPY_GROUPS]
  return COPY_GROUPS.map((g) => g.id).filter((id) => groups.includes(id))
}

/** Take a copy of a photo's edits, limited to the chosen groups. */
export function captureEdits(e: PhotoEdits, groups: readonly CopyGroup[], from: { name: string; path: string }): CopiedEdits {
  const g = new Set(groups)
  const eff = effectiveGlobal(e)
  const values: Partial<Adjustments> = {}
  for (const [group, keys] of Object.entries(GROUP_KEYS) as Array<[CopyGroup, AdjustmentKey[]]>) {
    if (!g.has(group)) continue
    for (const k of keys) values[k] = eff[k]
  }
  const out: CopiedEdits = { from: from.name, fromPath: from.path, groups: normalizeGroups([...g]), values }
  if (g.has('look')) {
    out.crs = e.crs ? { ...e.crs } : undefined
    out.look = e.look ? { ...e.look } : undefined
  }
  if (g.has('lens')) out.lens = e.lens ? { ...e.lens } : undefined
  if (g.has('crop')) out.geometry = e.geometry ? { ...e.geometry } : undefined
  if (g.has('local')) {
    out.locals = e.points
      .filter(isCopyableLocal)
      .map((p) => ({ ...p, thread: [...p.thread], adjustments: { ...p.adjustments }, copiedFrom: `${from.path}#${p.id}` }))
  }
  return out
}

/** Short description of what a copy holds, for menus and messages ("light, colour and look"). */
export function describeCopy(c: Pick<CopiedEdits, 'groups'>): string {
  const names = COPY_GROUPS.filter((g) => c.groups.includes(g.id)).map((g) => g.label.toLowerCase())
  const isDefault = DEFAULT_COPY_GROUPS.every((id) => c.groups.includes(id))
  if (isDefault) {
    const extra = COPY_GROUPS.filter((g) => !g.byDefault && c.groups.includes(g.id)).map((g) => g.label.toLowerCase())
    return extra.length ? `the whole look plus ${joinWords(extra)}` : 'the whole look'
  }
  return names.length ? joinWords(names) : 'nothing'
}

function joinWords(w: string[]): string {
  return w.length <= 1 ? (w[0] ?? '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`
}

/**
 * Apply a copy to a photo. Sliders are solved so the target's effective look matches the source
 * (its own whole-photo comment edits are kept and allowed for). Everything not in the copy stays.
 */
export function pasteEdits(
  target: PhotoEdits,
  c: CopiedEdits,
  newId: () => string,
  /** Where it's pasted: the photo's path and pixel size (for aspect-locked crops). */
  dest: { path?: string; width?: number; height?: number } = {}
): PhotoEdits {
  const g = new Set(c.groups)
  const eff = effectiveGlobal(target)
  const global: Adjustments = { ...target.global }
  for (const [k, v] of Object.entries(c.values) as Array<[AdjustmentKey, number]>) {
    const fromPins = (eff[k] ?? 0) - (target.global[k] ?? 0)
    const r = ADJUSTMENT_RANGES[k]
    global[k] = Math.min(r.max, Math.max(r.min, v - fromPins))
  }
  let next: PhotoEdits = { ...target, global: { ...global, ...clampAdjustments(global) } }
  if (g.has('look')) {
    const crsHistory = [...new Set([...(target.crsHistory ?? []), ...Object.keys(target.crs ?? {}), ...Object.keys(c.crs ?? {})])]
    next = {
      ...next,
      crs: c.crs ? { ...c.crs } : undefined,
      crsHistory: crsHistory.length ? crsHistory : undefined,
      look: c.look ? { ...c.look, before: target.look?.before ?? target.global } : undefined
    }
  }
  if (g.has('lens')) next = { ...next, lens: c.lens ? { ...c.lens } : undefined }
  if (g.has('crop')) {
    const geo = c.geometry ? { ...c.geometry, crop: { ...c.geometry.crop } } : undefined
    if (geo?.aspect && dest.width && dest.height) geo.crop = fitCrop(geo.crop, geo.aspect, dest.width / dest.height)
    next = { ...next, geometry: geo }
  }
  if (g.has('local') && c.locals) {
    // Pasting again from the same photo replaces everything pasted from it before (including
    // edits since deleted there) instead of stacking duplicates.
    const fromSource = `${c.fromPath}#`
    // Pasted back onto the source itself: the copied pins replace their originals.
    const originals = dest.path === c.fromPath ? new Set(c.locals.map((p) => `${c.fromPath}#${p.id}`)) : new Set<string>()
    const kept = next.points.filter((p) => !p.copiedFrom?.startsWith(fromSource) && !originals.has(`${c.fromPath}#${p.id}`))
    // A replaced pin keeps its id, so AI patches that baked it in (gen.bakedLocal) still match.
    const earlier = new Map(next.points.filter((p) => p.copiedFrom).map((p) => [p.copiedFrom!, p.id]))
    const pasted = c.locals.map((p) => {
      const original = originals.has(`${c.fromPath}#${p.id}`) ? p.id : undefined
      const id = original ?? earlier.get(p.copiedFrom!) ?? newId()
      return { ...p, id, ...(original ? { copiedFrom: undefined } : {}), thread: [...p.thread], adjustments: { ...p.adjustments } }
    })
    next = { ...next, points: [...kept, ...pasted] }
  }
  return next
}

/**
 * Refit a crop locked to `aspect` (width / height in pixels) for a photo whose frame is
 * `frameAspect` wide per unit of height: same centre and width where possible, inside the frame.
 */
export function fitCrop(r: CropRect, aspect: number, frameAspect: number): CropRect {
  let w = r.right - r.left
  let h = (w * frameAspect) / aspect
  if (h > 1) {
    w /= h
    h = 1
  }
  const cx = Math.min(1 - w / 2, Math.max(w / 2, (r.left + r.right) / 2))
  const cy = Math.min(1 - h / 2, Math.max(h / 2, (r.top + r.bottom) / 2))
  return { left: cx - w / 2, top: cy - h / 2, right: cx + w / 2, bottom: cy + h / 2 }
}
