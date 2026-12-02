// "Suggest fixes": Claude looks at a photo and lists what it would fix. Each item is applied as
// its own edit, so any of them can be taken back out in one click.

import type { Geometry } from './geometry'
import { clampAdjustments, type Adjustments } from './types'

export const FIX_CATEGORIES = ['colour', 'light', 'crop', 'retouch', 'remove', 'detail'] as const
export type FixCategory = (typeof FIX_CATEGORIES)[number]
export const FIX_CATEGORY_LABEL: Record<FixCategory, string> = {
  colour: 'Colour',
  light: 'Light',
  crop: 'Crop',
  retouch: 'Retouch',
  remove: 'Remove',
  detail: 'Detail'
}

/**
 * One suggested fix.
 * - "whole-photo": slider values for the whole photo, applied as their own whole-photo edit.
 * - "area": a comment at a point, applied as a pin exactly as if the photographer had clicked
 *   there and typed it (Claude then sets the sliders, or plans the removal, for that spot).
 * - "crop": crop and straighten.
 */
export interface FixSuggestion {
  id: string
  category: FixCategory
  title: string
  why: string
  apply: 'whole-photo' | 'area' | 'crop'
  /** Where it matters, 0..1 of the photo (the pin goes here). */
  x: number
  y: number
  adjustments?: Partial<Adjustments>
  /** "area": the comment the pin is created with. */
  instruction?: string
  /** "crop": the new geometry. */
  geometry?: Geometry
}

/** Claude's raw answer for one item (see FixSchema in main/claude.ts). */
export interface RawFix {
  category: string
  title: string
  why: string
  apply: string
  point: number[]
  adjustments: Partial<Adjustments>
  instruction: string
  crop: { angle: number; left: number; top: number; right: number; bottom: number } | null
}

const clamp01 = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d)

/** Checks and tidies Claude's list: drops items that can't be applied, clamps every number. */
export function normalizeFixes(raw: RawFix[], makeId: () => string): FixSuggestion[] {
  const out: FixSuggestion[] = []
  for (const r of raw) {
    // A photo has one crop: keep only the first one suggested.
    if (r.apply === 'crop' && out.some((f) => f.apply === 'crop')) continue
    const category = (FIX_CATEGORIES as readonly string[]).includes(r.category) ? (r.category as FixCategory) : 'light'
    const title = (r.title ?? '').trim()
    if (!title) continue
    const base = {
      id: makeId(),
      category,
      title: title.slice(0, 120),
      why: (r.why ?? '').trim().slice(0, 300),
      x: clamp01(r.point?.[0], 0.5),
      y: clamp01(r.point?.[1], 0.5)
    }
    if (r.apply === 'crop') {
      const c = r.crop
      if (!c) continue
      const angle = Number.isFinite(c.angle) ? Math.max(-15, Math.min(15, c.angle)) : 0
      let left = clamp01(c.left, 0)
      let top = clamp01(c.top, 0)
      let right = clamp01(c.right, 1)
      let bottom = clamp01(c.bottom, 1)
      if (right < left) [left, right] = [right, left]
      if (bottom < top) [top, bottom] = [bottom, top]
      // A crop that keeps less than a third of the photo each way is almost certainly a mistake.
      if (right - left < 0.35 || bottom - top < 0.35) continue
      if (Math.abs(angle) < 0.05 && left <= 0.005 && top <= 0.005 && right >= 0.995 && bottom >= 0.995) continue
      out.push({ ...base, category: 'crop', apply: 'crop', geometry: { angle, crop: { left, top, right, bottom } } })
    } else if (r.apply === 'area') {
      const instruction = (r.instruction ?? '').trim()
      if (!instruction) continue
      out.push({ ...base, apply: 'area', instruction: instruction.slice(0, 400) })
    } else {
      const adjustments = clampAdjustments(r.adjustments ?? {})
      for (const k of Object.keys(adjustments) as Array<keyof Adjustments>) if (!adjustments[k]) delete adjustments[k]
      if (!Object.keys(adjustments).length) continue
      out.push({ ...base, apply: 'whole-photo', adjustments })
    }
  }
  return out
}
