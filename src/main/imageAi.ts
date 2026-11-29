// Realistic adds and replacements ("put a sun sticker here", "replace the cup with a candle")
// come from an image model. It only paints a crop around the click; the app composites the
// result back inside the mask, so every other pixel of the photo stays the original.

import type { PaintRequest, PaintResult } from '../shared/types'

/** Defaults to OpenAI gpt-image-2.6-sunburst, top-ranked for image editing (late 2026). */
export async function paintWithImageAi(req: PaintRequest, key: string | null, model: string): Promise<PaintResult> {
  if (!key) return { ok: false, error: 'Add your OpenAI API key in Settings to add or replace things realistically.' }
  try {
    const res = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || 'gpt-image-2.6-sunburst',
        images: [{ image_url: req.imagePng }],
        mask: { image_url: req.maskPng },
        prompt: req.prompt,
        // Same size as the crop (sides are multiples of 16), so the result lines up exactly.
        size: `${req.width}x${req.height}`,
        quality: 'high',
        output_format: 'png',
        n: 1
      })
    })
    const body = (await res.json().catch(() => ({}))) as { data?: Array<{ b64_json?: string }>; error?: { message?: string } }
    if (!res.ok) return { ok: false, error: `Image AI error (${res.status}): ${body.error?.message ?? 'unknown error'}` }
    const b64 = body.data?.[0]?.b64_json
    if (!b64) return { ok: false, error: 'The image AI returned no image.' }
    return { ok: true, png: 'data:image/png;base64,' + b64 }
  } catch (e) {
    return { ok: false, error: 'Could not reach the image AI: ' + String(e) }
  }
}
