// Style templates: a look (whole-photo slider values) saved once and applied to other photos.
// Made from your own edits, learned from many edited photos, or imported from someone else
// (an AI Photo Editor template file or a Lightroom / Camera Raw .xmp preset).

import { ADJUSTMENT_KEYS, clampAdjustments, type Adjustments } from './types'
import { effectiveGlobal, parseCrs } from './xmp'

export interface StyleTemplate {
  id: string
  name: string
  /** Slider values the template sets. Keys it leaves out keep the photo's current values. */
  adjustments: Partial<Adjustments>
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
export function applyTemplate(edits: Parameters<typeof effectiveGlobal>[0], t: Pick<StyleTemplate, 'adjustments'>): Adjustments {
  const effective = effectiveGlobal(edits)
  const target = clampAdjustments(t.adjustments)
  const out = { ...edits.global }
  for (const k of Object.keys(target) as Array<keyof Adjustments>) {
    const fromPins = (effective[k] ?? 0) - (edits.global[k] ?? 0)
    out[k] = (target[k] ?? 0) - fromPins
  }
  return { ...out, ...clampAdjustments(out) }
}

/** Read a shared template: our own JSON format or a Lightroom / Camera Raw .xmp preset. */
export function parseTemplateFile(text: string, fileName: string): { name: string; adjustments: Partial<Adjustments> } {
  const base = fileName.replace(/\.[^.]+$/, '')
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed) as Partial<TemplateFile>
    const adjustments = clampAdjustments(j.adjustments ?? {})
    if (!Object.keys(adjustments).length) throw new Error('This template has no slider values.')
    return { name: typeof j.name === 'string' && j.name.trim() ? j.name.trim().slice(0, 80) : base, adjustments }
  }
  if (!/crs:|camera-raw-settings/i.test(trimmed)) throw new Error('Not a template or Lightroom preset.')
  // Presets for JPEGs use relative white balance; raw presets an absolute Kelvin value, which is
  // turned into a relative shift from daylight.
  const adjustments = parseCrs(trimmed, { isRaw: false })
  if (adjustments.temperature === undefined) {
    const raw = parseCrs(trimmed, { isRaw: true, asShotKelvin: 5500 })
    if (raw.temperature !== undefined) adjustments.temperature = raw.temperature
    if (raw.tint !== undefined) adjustments.tint = raw.tint
  }
  const clamped = clampAdjustments(adjustments)
  if (!Object.keys(clamped).length) throw new Error('This preset has no settings the editor supports (tone, colour and presence sliders).')
  const name =
    /<crs:Name>\s*<rdf:Alt>\s*<rdf:li[^>]*>([^<]+)<\/rdf:li>/.exec(trimmed)?.[1] ??
    /crs:PresetName="([^"]+)"/.exec(trimmed)?.[1] ??
    /crs:Name="([^"]+)"/.exec(trimmed)?.[1] ??
    base
  return { name: name.trim().slice(0, 80), adjustments: clamped }
}

export function toTemplateFile(t: StyleTemplate): TemplateFile {
  return { kind: 'ai-photo-editor-template', version: 1, name: t.name, adjustments: t.adjustments }
}
