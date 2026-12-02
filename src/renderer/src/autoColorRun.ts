// Runs auto colour on one photo: the measured correction first (instant, free), then Claude's
// colourist pass when an API key is set, then the skin and clipping guards on Claude's values.

import { autoColor, clipping, describeAnalysis, protectSkin, samplePixels } from '@shared/autoColor'
import { renderPreview } from '@shared/preview'
import { clampAdjustments, type Adjustments } from '@shared/types'
import { api } from './api'
import { toCanvas } from './imageUtils'

export interface AutoColorOutcome {
  adjustments: Partial<Adjustments>
  explanation: string
  /** False when only the measured correction was used (no API key, or Claude failed). */
  refined: boolean
}

const sentence = (notes: string[]): string => {
  if (!notes.length) return 'This photo was already well balanced; only small touches.'
  const s = notes.length === 1 ? notes[0] : `${notes.slice(0, -1).join(', ')} and ${notes[notes.length - 1]}`
  return s[0].toUpperCase() + s.slice(1) + '.'
}

function jpeg(base: ImageData, adjustments?: Partial<Adjustments>): string {
  const pixels = new Uint8ClampedArray(base.data)
  if (adjustments) renderPreview(pixels, [{ adjustments }])
  const c = document.createElement('canvas')
  c.width = base.width
  c.height = base.height
  c.getContext('2d')!.putImageData(new ImageData(pixels, base.width, base.height), 0, 0)
  return toCanvas(c, 1568).toDataURL('image/jpeg', 0.9)
}

/**
 * @param base the photo as shot (no adjustments), at working resolution
 * @param onMeasured called with the measured correction as soon as it's ready (before Claude)
 */
export async function autoColorPhoto(
  base: ImageData,
  photoPath: string,
  useClaude: boolean,
  onMeasured?: (adjustments: Partial<Adjustments>, explanation: string) => void
): Promise<AutoColorOutcome> {
  const samples = samplePixels(base.data, base.width, base.height)
  const measured = autoColor(samples)
  const measuredText = sentence(measured.notes)
  onMeasured?.(measured.adjustments, measuredText)
  if (!useClaude) return { adjustments: measured.adjustments, explanation: measuredText, refined: false }

  let res
  try {
    res = await api.autoCorrect({
      asShotJpeg: jpeg(base),
      measuredJpeg: jpeg(base, measured.adjustments),
      measured: measured.adjustments,
      measurements: describeAnalysis(measured.analysis),
      photoPath
    })
  } catch (err) {
    const why = String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, '')
    return { adjustments: measured.adjustments, explanation: `${measuredText} (Claude’s refinement didn’t run: ${why})`, refined: false }
  }

  // Guards: Claude judges, the measurements check. Skin is kept in the natural range, and a
  // result that blows out much more of the photo than the measured one is pulled back.
  let adj: Partial<Adjustments> = { ...res.adjustments }
  const guard = protectSkin(samples, adj, res.skinBoxes.map((box) => ({ box })))
  adj = guard.adjustments
  const limit = Math.max(0.015, clipping(samples, measured.adjustments).highlights * 1.5)
  for (let i = 0; i < 6 && clipping(samples, adj).highlights > limit; i++) {
    adj = { ...adj, exposure: Math.round(((adj.exposure ?? 0) - 0.1) * 100) / 100 }
  }
  return {
    adjustments: clampAdjustments(adj),
    explanation: guard.note && !/skin/i.test(res.explanation) ? `${res.explanation} Skin tones kept natural.` : res.explanation,
    refined: true
  }
}
