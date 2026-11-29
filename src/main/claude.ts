// Turns "click + comment" into Camera Raw style adjustments using Claude's vision.
//
// Claude never edits pixels. It looks at the photo, the clicked point and the selected
// region, and returns slider values that the raw engine then applies at full quality.

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { ADJUSTMENT_RANGES, clampAdjustments, type InterpretRequest, type InterpretResult } from '../shared/types'

export const DEFAULT_MODEL = 'claude-opus-5-5'

const AdjustmentSchema = z.object({
  exposure: z.number().describe('Stops, -5..+5. Small changes are 0.1-0.7.'),
  contrast: z.number(),
  highlights: z.number(),
  shadows: z.number(),
  whites: z.number(),
  blacks: z.number(),
  temperature: z.number().describe('Relative white balance, negative = cooler/bluer, positive = warmer/yellower'),
  tint: z.number().describe('Negative = greener, positive = more magenta'),
  vibrance: z.number(),
  saturation: z.number(),
  clarity: z.number(),
  dehaze: z.number(),
  texture: z.number()
})

const ResultSchema = z.object({
  scope: z.enum(['local', 'global']).describe('local = only the selected region around the pin; global = whole photo'),
  adjustments: AdjustmentSchema.describe(
    'The FULL set of values for this pin (not a delta from the previous turn). Use 0 for anything that should not change.'
  ),
  explanation: z.string().describe('One or two short sentences to the photographer saying what you changed and why.'),
  needs_generative: z
    .boolean()
    .describe('True only if the request cannot be done with tone/colour adjustments, e.g. removing or adding objects.')
})

const SYSTEM = `You are the retouching assistant inside a professional photo editor used by a working photographer.
The photographer clicks a point on a photo and writes what they want changed there, like leaving a comment.
You answer by choosing Adobe Camera Raw / Lightroom slider values. A raw engine applies them to the original file at full resolution, so you never touch pixels yourself.

How to decide:
- Look at the clicked point (marked with a red ring) and, when provided, the highlighted mask image showing the region that point selected.
- Use scope "local" when the comment is about that thing ("this sky", "her face", "the shadows under the bridge"). Use "global" when it is about the whole photo ("make it warmer overall", "the whole image is too dark").
- Be subtle and professional. Prefer small, natural moves; a photographer can always ask for more. Typical ranges: exposure 0.1-0.7, other sliders 5-35.
- Ranges: exposure -5..5; every other slider -100..100.
- On follow-ups like "a bit less" or "more", return the full new values for this pin, adjusted from the previous values shown.
- If the request needs generative edits (removing people, adding objects, replacing a sky), set needs_generative true, keep adjustments at 0 unless part of the request is tonal, and say so plainly.
- Keep the explanation short and concrete, like a colleague: "Pulled the sky down 0.6 stop and added a little dehaze so the clouds hold detail."`

export class ClaudeInterpreter {
  private client: Anthropic | null = null
  constructor(
    private getKey: () => string | null,
    private getModel: () => string
  ) {}

  private ensureClient(): Anthropic {
    const key = this.getKey()
    if (!key) throw new Error('Add your Anthropic API key in Settings first.')
    if (!this.client || (this.client as unknown as { apiKey: string }).apiKey !== key) {
      this.client = new Anthropic({ apiKey: key })
    }
    return this.client
  }

  async interpret(req: InterpretRequest): Promise<InterpretResult> {
    const client = this.ensureClient()
    const b64 = (dataUrl: string) => dataUrl.replace(/^data:image\/\w+;base64,/, '')
    const { pin } = req

    const history = pin.thread
      .slice(0, -1)
      .map((m) => `${m.role === 'user' ? 'Photographer' : 'You'}: ${m.text}`)
      .join('\n')
    const latest = pin.thread[pin.thread.length - 1]?.text ?? ''

    const context = [
      `Pin position: x=${(pin.x * 100).toFixed(1)}%, y=${(pin.y * 100).toFixed(1)}% from the top-left.`,
      `Current global sliders (already applied to the photo you see, along with any other pins; this pin's own previous values are not applied in the image): ${JSON.stringify(req.global)}`,
      pin.thread.length > 1 ? `Previous values for this pin (scope ${pin.scope}): ${JSON.stringify(pin.adjustments)}` : '',
      history ? `Conversation on this pin so far:\n${history}` : '',
      `Photographer's comment: "${latest}"`
    ]
      .filter(Boolean)
      .join('\n\n')

    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: 'The photo, with the clicked point marked by a red ring:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(req.previewJpeg) } }
    ]
    if (req.maskOverlayJpeg) {
      content.push(
        { type: 'text', text: 'The region the click selected (highlighted, everything else dimmed):' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(req.maskOverlayJpeg) } }
      )
    }
    content.push({ type: 'text', text: context })

    const response = await client.beta.messages.parse({
      model: this.getModel() || DEFAULT_MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: zodOutputFormat(ResultSchema) },
      // If a safety classifier declines the request, the server retries on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content }]
    })

    if (response.stop_reason === 'refusal') {
      throw new Error('Claude declined this request. Try rewording the comment.')
    }
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')

    const adjustments = clampAdjustments(parsed.adjustments)
    // Drop zeros so the pin only stores what it changes.
    for (const k of Object.keys(adjustments) as Array<keyof typeof ADJUSTMENT_RANGES>) {
      if (!adjustments[k]) delete adjustments[k]
    }
    return {
      scope: parsed.scope,
      adjustments,
      explanation: parsed.explanation,
      needsGenerative: parsed.needs_generative
    }
  }
}
