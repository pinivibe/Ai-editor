// Turns "click + comment" into Camera Raw style adjustments using Claude's vision.
//
// Claude never edits pixels. It looks at the photo, the clicked point and the selected
// region, and returns slider values that the raw engine then applies at full quality.

import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { Geometry } from '../shared/geometry'
import { FIX_CATEGORIES, normalizeFixes, type FixSuggestion } from '../shared/fixes'
import { ADJUSTMENT_KEYS, ADJUSTMENT_RANGES, COLOR_BANDS, type AdjustmentKey, CULL_ISSUES, clampAdjustments, type CullIssue, type Adjustments, type InterpretRequest, type InterpretResult, type SelectionSpec, type AutoCorrectRequest, type AutoCorrectResult } from '../shared/types'

export const DEFAULT_MODEL = 'claude-opus-5-5'

/**
 * Slider values are returned as a short list of { slider, value } pairs, not as one object
 * with a field per slider. An object with ~60 required number fields compiles into a
 * structured-output grammar that the API rejects as too large ("The compiled grammar is too
 * large"), so the per-slider guidance lives in the system prompts (SLIDER_GUIDE) instead.
 * Sliders that are left out stay at 0.
 */
export const AdjustmentSchema = z.array(
  z.object({
    slider: z.enum(ADJUSTMENT_KEYS as [AdjustmentKey, ...AdjustmentKey[]]),
    value: z.number()
  })
)

/** The list form back into slider values (unknown names dropped, later duplicates win). */
export function listToAdjustments(list: Array<{ slider: string; value: number }> | undefined): Partial<Adjustments> {
  const out: Partial<Adjustments> = {}
  for (const item of list ?? []) {
    if (!item || !(item.slider in ADJUSTMENT_RANGES) || !Number.isFinite(item.value)) continue
    out[item.slider as AdjustmentKey] = item.value
  }
  return out
}

const SLIDER_NOTES: Partial<Record<AdjustmentKey, string>> = {
  exposure: 'stops, -5..+5; small changes are 0.1-0.7',
  temperature: 'relative white balance, negative = cooler/bluer, positive = warmer/yellower',
  tint: 'negative = greener, positive = more magenta',
  curveHighlights: 'tone curve, brightest quarter of tones',
  curveLights: 'tone curve, upper midtones',
  curveDarks: 'tone curve, lower midtones',
  curveShadows: 'tone curve, darkest quarter of tones',
  sharpening: '-40..110, added to the default sharpening. Eyes, hair, fabric detail: 20-50. Skin: leave 0 or slightly negative',
  noiseReduction: '0..100 luminance noise reduction, for grainy high-ISO or dark areas: 15-40',
  colorNoise: '-25..75, added to the default colour noise reduction. Usually 0',
  gradeShadowHue: 'colour grading, shadows wheel hue 0..360 (0 red, 40 orange, 60 yellow, 120 green, 180 cyan, 220 blue, 280 purple). Only used when its saturation is above 0',
  gradeShadowSat: 'colour grading, shadows saturation 0..100. Subtle grades are 5-20',
  gradeShadowLum: 'colour grading, shadows luminance -100..100. Usually 0',
  gradeMidHue: 'colour grading, midtones hue 0..360',
  gradeMidSat: 'colour grading, midtones saturation 0..100',
  gradeMidLum: 'colour grading, midtones luminance -100..100',
  gradeHighHue: 'colour grading, highlights hue 0..360',
  gradeHighSat: 'colour grading, highlights saturation 0..100',
  gradeHighLum: 'colour grading, highlights luminance -100..100',
  gradeGlobalHue: 'colour grading, global hue 0..360',
  gradeGlobalSat: 'colour grading, global saturation 0..100',
  gradeGlobalLum: 'colour grading, global luminance -100..100',
  gradeBlending: 'colour grading blending, -50..50 relative to the default. Usually 0',
  gradeBalance: 'colour grading balance -100 (favour shadows) .. 100 (favour highlights). Usually 0'
}
for (const b of COLOR_BANDS) {
  SLIDER_NOTES[`hue${b}` as AdjustmentKey] = `colour mixer hue of ${b.toLowerCase()}s, -100..100 (moves toward the neighbouring colour)`
  SLIDER_NOTES[`sat${b}` as AdjustmentKey] = `colour mixer saturation of ${b.toLowerCase()}s, -100..100`
  SLIDER_NOTES[`lum${b}` as AdjustmentKey] = `colour mixer luminance of ${b.toLowerCase()}s, -100..100`
}

/** Appended to every system prompt whose answer includes slider values. */
export const SLIDER_GUIDE = `Slider values are a list of { "slider", "value" } pairs. List only the sliders you change; any slider you leave out stays at 0. Each slider at most once. The sliders:
${ADJUSTMENT_KEYS.map((k) => `- ${k}${SLIDER_NOTES[k] ? `: ${SLIDER_NOTES[k]}` : ''}`).join('\n')}`

const SelectionSchema = z
  .object({
    kind: z
      .enum(['clicked', 'object', 'people', 'background', 'zone'])
      .describe(
        'Which area a LOCAL edit (or a "remove") applies to. clicked = keep the region the click selected, as shown in the highlighted image (only when it already matches what the photographer means). object = the whole clicked thing, re-found with include/exclude points (use when the click only got part of it, e.g. just a shirt when they mean the person, or got too much). people = every person / main subject at include_points, whole bodies including hair. background = everything EXCEPT the people / subjects at include_points ("brighten the background", "darken behind her"). zone = one surface or zone of the scene, like the sky, water, grass or a wall, grown from the click and limited by box.'
      ),
    include_points: z
      .array(z.array(z.number()))
      .describe(
        'Points [x, y] (fractions 0-1 of width/height). object: 1-4 extra points on parts of the thing the click missed. people / background: 5-10 points per person or subject spread over all of it (hair, face, torso, both arms, hands, legs, feet, anything held). Empty for clicked and zone.'
      ),
    exclude_points: z
      .array(z.array(z.number()))
      .describe('Points [x, y] on things that must NOT be selected (a nearby person, an object that got picked up by mistake). Usually empty.'),
    box: z.array(z.number()).describe('For zone: [left, top, right, bottom] fractions around the whole zone (the full sky down to the horizon). Empty otherwise.')
  })
  .describe('The area the edit applies to. Ignored for scope "global" and for generative "paint" (which has its own target).')
const ResultSchema = z.object({
  selection: SelectionSchema,
  scope: z.enum(['local', 'global']).describe('local = only the selected region around the pin; global = whole photo'),
  adjustments: AdjustmentSchema.describe(
    'The FULL set of values for this pin (not a delta from the previous turn), as a list of the sliders it changes. Leave out anything that should not change.'
  ),
  explanation: z.string().describe('One or two short sentences to the photographer saying what you changed and why.'),
  needs_generative: z
    .boolean()
    .describe('True when the request adds, removes or replaces something in the photo (needs generated pixels).'),
  generative: z
    .object({
      kind: z
        .enum(['remove', 'paint'])
        .describe('remove = erase the thing the click selected (filled from its surroundings); paint = realistic photographic add or replace done by an image model'),
      description: z.string().describe('A few words naming the change, e.g. "Yellow sun sticker", "Removed bottle"'),
      prompt: z
        .string()
        .describe(
          'For kind "paint": ONLY the requested change, never people or things the photographer didn\'t ask about. What should appear in the painted area, written for a photorealistic image model, matching the photo\'s light, perspective, grain and focus, e.g. "a real glossy yellow sun-shaped vinyl sticker stuck flat on the weathered bark, soft overcast daylight, slight shadow at its edge". Empty string for "remove".'
        ),
      target: z
        .enum(['object', 'area', 'region', 'background'])
        .describe(
          'For kind "paint": object = repaint exactly the thing the click selected (replace that one object); area = a round area centred on the click (add something new there); region = one surface or zone of the scene such as the sky, water, a wall or the grass, found from the click and limited by "box"; background = replace EVERYTHING except the people / main subjects (the whole background, the whole scene behind someone, "put them in a jungle / on a beach").'
        ),
      keep_points: z
        .array(z.array(z.number()))
        .describe(
          'For target "background": points [x, y] (fractions 0-1) on every person or subject to keep, 5-10 per subject spread over all of it (hair, face, torso, both arms/hands, legs, feet, anything they hold), so the whole subject is found. Empty array otherwise.'
        ),
      box: z
        .array(z.number())
        .describe(
          'As [left, top, right, bottom], fractions 0-1 of the photo width/height. For target "region" (and "remove" of a large zone): the whole zone, generous enough to cover all of it (e.g. the whole sky down to the treeline). For target "area": a TIGHT box around exactly where the new thing goes and nothing more (sunglasses: just the eyes from temple to temple, from eyebrows to the top of the nose; a hat: just above the head). Empty array for "object".'
        ),
      size: z
        .number()
        .describe('For "paint" with target "area": diameter of the area as a fraction of the photo\'s long edge, big enough for the new thing plus a little margin, typically 0.08-0.4. Otherwise 0.')
    })
    .nullable()
    .describe('Required when needs_generative is true; null otherwise.')
})

/** A [left, top, right, bottom] box in 0-1 coordinates, or undefined. */
function validBox(b: number[] | undefined): [number, number, number, number] | undefined {
  if (!b || b.length !== 4 || b.some((v) => !Number.isFinite(v))) return undefined
  const [l, t, r, bt] = b.map((v) => Math.min(1, Math.max(0, v)))
  return r - l > 0.02 && bt - t > 0.02 ? [l, t, r, bt] : undefined
}

const SYSTEM = `You are the retouching assistant inside a professional photo editor used by a working photographer.
The photographer clicks a point on a photo and writes what they want changed there, like leaving a comment.
You answer by choosing Adobe Camera Raw / Lightroom slider values. A raw engine applies them to the original file at full resolution, so you never touch pixels yourself.

How to decide:
- Look at the clicked point (marked with a red ring) and, when provided, the highlighted mask image showing the region that point selected.
- Use scope "local" when the comment is about that thing ("this sky", "her face", "the shadows under the bridge"). Use "global" when it is about the whole photo ("make it warmer overall", "the whole image is too dark").
- Make the change the photographer asked for clearly visible at a glance, while keeping it natural and professional. Match the strength of the words: "a touch" is small, "too dark" or "make it pop" is a clear move. Typical ranges: exposure 0.3-1.5 stops, other sliders 15-60. Combine sliders the way a retoucher would (e.g. brighter face = exposure + shadows + a little clarity).
- Ranges: exposure -5..5; colour grading hues 0..360 and saturations 0..100; every other slider -100..100.
- For one colour ("bluer sky", "less orange skin", "greener grass", "make the red dress pop") use the colour mixer (hue / sat / lum of that colour band); for a mood or tint in the shadows / highlights ("teal shadows", "warm highlights", "cinematic") use colour grading. Combine with the basic sliders when needed.
- On follow-ups like "a bit less" or "more", return the full new values for this pin, adjusted from the previous values shown.
- Selection (masking) for local edits and removals: look at the highlighted image of what the click selected and decide if it is really the area the photographer means. A click often catches only part of a thing (a shirt instead of the person, one cloud instead of the sky, one tree instead of the background). Then set "selection" to the area they mean: the whole person ("object" or "people"), everything behind the people ("background"), or the whole sky / water / lawn ("zone" with a box). If the click's region is right, use "clicked". The selection is computed with a segmentation model from your points, so place points ON the thing (well inside it, not on its edge).
  - Photographer says the mask / selection is wrong ("it also brightened her face", "include the hair", "only the sky, not the trees"): fix the selection (exclude_points on what must stay out, include_points on what's missing), keep the same slider values.
  - Edits about the sky, background or a surface must never spill onto people: when people are near, use "background" or "zone", not a bigger circle.
- If the request adds, removes or replaces something, set needs_generative true and fill in "generative". The change becomes its own layer at full resolution and touches nothing outside its area.
  - Removing something (a distraction, a person, a spot): kind "remove". The click's selection is erased and filled from the surroundings.
  - Adding or replacing anything (an object, a sticker, a person, a plant, a different sky): kind "paint" with a detailed prompt. Everything must look like it was really photographed in this scene: a "sticker" is a real physical sticker on the surface, not flat clip-art.
  - Do exactly what was asked and nothing more. The prompt describes only the requested change (for "blue sunny sky" it describes only the sky), never people, faces, expressions or accessories the photographer did not ask about (when they ask for sunglasses, describe the sunglasses). Nothing else in the photo may change.
  - Replacing the whole background or setting ("change the background to a jungle", "put her on a beach", "entire background"): target "background" with keep_points covering every person / subject. Everything else in the frame is repainted; the subjects stay pixel for pixel.
  - Pick the target by the size of what changes. Replacing the sky, water, a wall or another single zone: target "region" with a "box" around the whole zone (the full sky down to the trees and buildings, not just the clicked spot). Replacing one clicked object: "object". Adding something new, including putting something on a person (sunglasses, a hat, a necklace): "area" with a tight "box" for just that thing, never "object" (that would repaint the whole person). The person's face, eyes, expression and skin are kept pixel for pixel; only the new thing is laid over them.
  - Never let a person or face be inside a paint area unless the request is about that person.
  - Leave adjustments empty unless part of the request is also tonal.
  - For generative changes the image AI paints AFTER you answer, and you cannot see its result. So the explanation says what you asked it to paint and where, in the present tense ("Painting a dense jungle behind her; she stays untouched."), never that it is done or that it worked. The editor reports what actually changed once it's painted.
  - If the photographer says a previous attempt didn't work or only did part of it, believe them: choose a bigger target (usually "background" or a larger "region" box) rather than repeating the same one.
- On a follow-up for a generative pin ("bigger", "more orange", "move it left" isn't possible, so suggest a new pin), return the full updated generative request; it is made again.
- Keep the explanation short and concrete, like a colleague: "Pulled the sky down 0.6 stop and added a little dehaze so the clouds hold detail."`

const AUTO_SYSTEM = `You are a senior colourist doing the base colour correction of a photograph, the way a top Lightroom / Camera Raw retoucher works before any creative look: white balance, exposure, tonal range, colour, skin.

You get three things:
1. The photo exactly as shot (no adjustments).
2. The same photo after the editor's measured auto correction, with the slider values it used. Those values were solved from the pixels: white balance from the near-neutral greys, exposure from the photo's key, whites and blacks so the histogram fills the range without clipping. Treat them as an accurate starting point, not a guess.
3. The measurements (brightness percentiles, clipping, colour cast of the neutrals, colourfulness, haze, skin hue and saturation).

Your job: return the final whole-photo slider values, refining the measured correction with the judgement a machine doesn't have.
- White balance: keep the measured values unless the scene needs judgement. Keep the mood of the light (golden hour and candlelight stay warm, blue hour stays cool, sunset skies keep their colour); remove casts the eye would not see in person (green fluorescent, blue open shade on skin, orange tungsten that is too strong). If the near-neutral pixels are actually coloured things (a beige wall, sand, a red brick street), the measurement is fooled: correct by eye instead. Skin decides when there are people.
- Skin: natural, healthy and consistent with the person's real complexion, never orange, grey, magenta, green or over-saturated. Use the colour mixer's orange (and red) hue / saturation / luminance for fine skin control (e.g. satOrange -5..-15 for ruddy or orange skin, lumOrange +5..+15 to brighten skin), never a global shift that ruins the rest.
- Exposure and tones: the subject correctly exposed, faces bright and open. Low-key and high-key scenes keep their character. No HDR look, no grey haze, nothing important crushed or blown.
- Colour: clean, natural and rich. Prefer vibrance over saturation. Use the colour mixer like a pro: e.g. tame neon greens (satGreen -10, hueGreen toward yellow for foliage), deepen a pale sky (satBlue +, lumBlue -), keep reds from bleeding. Small, purposeful moves.
- Colour grading: at most a very subtle polish (saturation under 10), or none. This is a correction, not a style.
- Presence: texture / clarity 0..+15, dehaze only for real haze.
- Ranges: exposure -5..5; colour grading hues 0..360 and saturations 0..100; everything else -100..100. List only the sliders you use.

Also mark where people's skin is: a box around each visible face (and large areas of bare skin such as arms or legs if clearly visible), as [left, top, right, bottom] fractions of the photo. Empty when there are no people. The editor uses these boxes to measure skin and keep it within the natural range.

Explanation: one short plain sentence for the photographer saying what you corrected (e.g. "Removed the green cast, opened up her face and calmed the orange in the skin").`

const AutoSchema = z.object({
  adjustments: AdjustmentSchema,
  skin_boxes: z.array(z.array(z.number())).describe('Boxes [left, top, right, bottom] (fractions 0-1) around each face / large area of bare skin. Empty if no people.'),
  explanation: z.string()
})

/** Lighter jobs (suggesting a look, culling) run on Sonnet: fast and half the price of Opus. */
export const SONNET_MODEL = 'claude-sonnet-5-5'

const SUGGEST_SYSTEM = `You are a senior photo editor helping a working photographer pick a look (preset) for a photo.
You see the photo as it is now, plus the photographer's saved and imported looks, each with the slider values it sets.
- Pick up to three of their looks that would suit THIS photo best (light, subject, mood, skin tones, season), best first, each with one short plain reason.
- Only pick looks that genuinely fit. If none fit well, return no picks.
- Also design one custom look for this photo: a tasteful, finished creative grade as whole-photo slider values (creative, not just a neutral correction; tone curve sliders welcome). Give it a short evocative name (2-3 words) and one sentence on the feeling.
- Never suggest generative changes. Plain words, no jargon.`

const SuggestSchema = z.object({
  picks: z.array(z.object({ template_id: z.string(), reason: z.string() })).describe('Best first, at most three, only ids from the list'),
  custom: z.object({ name: z.string(), adjustments: AdjustmentSchema, explanation: z.string() })
})

const CULL_SYSTEM = `You are a professional photo editor culling a shoot for a working photographer (families, portraits, events).
For each numbered photo, judge it the way a picky human editor would:
- Technical: focus on the eyes / subject, motion blur, exposure that can't be saved, framing.
- People: closed eyes, awkward expressions, someone looking away when the others are engaged, cut-off limbs.
- Duplicates: among near-identical frames, rate the best one higher and the rest lower.
- Story and emotion: real moments, connection and expression earn the top ratings.
Stars: 5 = portfolio / hero shot, 4 = strong keeper, 3 = usable, 2 = weak, 1 = reject.
Flag: "pick" for clear keepers (4-5 stars), "reject" for clear rejects (missed focus, eyes closed, unusable), otherwise "none".
Reason: under 12 words, plain and kind (the editor reads these).
Issues: list every problem you can actually see (eyes closed, blurry, missed focus, looking away, awkward expression, too dark, too bright, crooked, cut off). Leave it empty when there's nothing wrong. Only report what is visible; never guess.
Bursts: when photos are listed as a burst (the same moment shot several times), compare them closely, frame by frame: eyes open, sharpest focus on the eyes, best expression. Mark exactly one of them best_in_burst (true), give it the highest rating of the burst, and rate the others in that burst at most 3 stars unless one is clearly a different, equally strong moment. A photo that is not in a burst has best_in_burst false.
Some photos come with a note from a sharpness check; use it as a hint, but trust what you see.`

export interface CullInput {
  jpeg: string
  path: string
  /** A note from the local checks, e.g. "Looks softer than the rest of the shoot". */
  note?: string
}
export interface CullResult {
  stars: number
  flag: 'pick' | 'reject' | 'none'
  reason: string
  issues: CullIssue[]
  best: boolean
}

const CullSchema = z.object({
  photos: z.array(
    z.object({
      index: z.number().int(),
      stars: z.number().int(),
      flag: z.enum(['pick', 'reject', 'none']),
      reason: z.string(),
      issues: z.array(z.enum(CULL_ISSUES)),
      best_in_burst: z.boolean()
    })
  )
})

const FIXES_SYSTEM = `You are a senior photo editor and retoucher reviewing one photo for a working photographer (families, portraits, events). List what you would fix to make it a finished, professional image, the way a top Lightroom / Photoshop editor would, best first.

Look at everything:
- Colour: white balance casts, skin tones, muddy or neon colour.
- Light: exposure, blown highlights, blocked shadows, flat or harsh contrast, haze.
- Crop: a crooked horizon or verticals, a distracting edge, weak framing.
- Retouch: tonal retouching of the subject (brighten the eyes, lift the face out of shadow, soften harsh light on skin, even out redness).
- Remove: distractions (litter, a sign, a pole growing out of a head, a bright spot, sensor dust, a stray object at the edge, a stranger in the background).
- Detail: sharpening, noise in dark or high-ISO areas.

How each item is applied (field "apply"):
- "whole-photo": slider values for the whole photo in "adjustments" (Lightroom units: exposure -5..5 stops, everything else -100..100; 0 = no change). Each whole-photo item is its own separate edit stacked on the others, so give only the sliders for THAT item (white balance item: temperature/tint; shadows item: shadows/blacks...). Never repeat the same slider in two items.
- "area": a fix for one spot or thing. "point" is [x, y] (fractions 0-1 from the top-left) placed squarely ON that thing, and "instruction" is the short comment the photographer would type after clicking there, e.g. "brighten her eyes a little", "remove this bottle", "darken this bright patch of sky". Another AI carries it out on exactly what the click selects.
- "crop": "crop" holds angle (degrees, positive = clockwise, usually within ±5) and the crop as left/top/right/bottom fractions (0-1) of the straightened photo. At most one crop item. Only suggest it when the photo clearly needs it.

Rules:
- Only real problems you can see. Natural and professional: no HDR look, no creative grade (that is a separate feature).
- People are never changed: never suggest adding, removing or reshaping anything on the main subjects (faces, bodies, expressions, hair, clothing). Retouching on people is light and colour only. Removing a whole person is only for a stranger clearly in the background, never someone who is part of the photo.
- Removals are only for things that are clearly distracting and small enough to fill believably.
- Usually 3-8 items, fewer when the photo is already good (an empty list is fine for a finished photo).
- "title": a few plain words ("Warm up the white balance", "Remove the bottle on the table"). "why": one short sentence on what you see.
- "point" is required for every item; for whole-photo and crop items put it where the problem shows most.
- Fill unused fields with neutral values: adjustments an empty list when not whole-photo, instruction "" when not area, crop null when not crop.`

const FixSchema = z.object({
  fixes: z.array(
    z.object({
      category: z.enum(FIX_CATEGORIES),
      title: z.string(),
      why: z.string(),
      apply: z.enum(['whole-photo', 'area', 'crop']),
      point: z.array(z.number()).describe('[x, y], fractions 0-1 from the top-left'),
      adjustments: AdjustmentSchema,
      instruction: z.string(),
      crop: z.object({ angle: z.number(), left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }).nullable()
    })
  )
})

export type UsageHook = (kind: 'comment' | 'auto-colour' | 'preset' | 'culling' | 'fixes', model: string, usage: Anthropic.Beta.BetaUsage, photoPath?: string) => void

export class ClaudeInterpreter {
  private client: Anthropic | null = null
  constructor(
    private getKey: () => string | null,
    private getModel: () => string,
    private onUsage: UsageHook = () => undefined
  ) {}

  private ensureClient(): Anthropic {
    const key = this.getKey()
    if (!key) throw new Error('Add your Anthropic API key in Settings first.')
    if (!this.client || (this.client as unknown as { apiKey: string }).apiKey !== key) {
      this.client = new Anthropic({ apiKey: key })
    }
    return this.client
  }

  /** Which of the photographer's looks suits this photo, plus one custom look designed for it (Sonnet). */
  async suggestLook(
    previewJpeg: string,
    templates: Array<{ id: string; name: string; adjustments: Partial<Adjustments> }>,
    photoPath?: string
  ): Promise<{ picks: Array<{ templateId: string; reason: string }>; custom: { name: string; adjustments: Partial<Adjustments>; explanation: string } }> {
    const client = this.ensureClient()
    const list = templates.length
      ? templates.map((t) => `- id ${t.id}: "${t.name}" sets ${JSON.stringify(t.adjustments)}`).join('\n')
      : '(The photographer has no saved looks yet.)'
    const response = await client.beta.messages.parse({
      model: SONNET_MODEL,
      max_tokens: 8000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low', format: zodOutputFormat(SuggestSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: `${SUGGEST_SYSTEM}\n\n${SLIDER_GUIDE}`,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: previewJpeg.replace(/^data:image\/\w+;base64,/, '') } },
            { type: 'text', text: `The photographer's looks:\n${list}\n\nSuggest the best looks for this photo, and design one custom look.` }
          ]
        }
      ]
    })
    this.onUsage('preset', response.model ?? SONNET_MODEL, response.usage, photoPath)
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to suggest a look for this photo.')
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')
    const ids = new Set(templates.map((t) => t.id))
    return {
      picks: parsed.picks.filter((p) => ids.has(p.template_id)).slice(0, 3).map((p) => ({ templateId: p.template_id, reason: p.reason })),
      custom: { name: parsed.custom.name, adjustments: clampAdjustments(listToAdjustments(parsed.custom.adjustments)), explanation: parsed.custom.explanation }
    }
  }

  /** What should be fixed in this photo: colour, light, crop, retouching, distractions to remove (Sonnet). */
  async suggestFixes(previewJpeg: string, photoPath?: string, geometry?: Geometry): Promise<FixSuggestion[]> {
    const client = this.ensureClient()
    const response = await client.beta.messages.parse({
      model: SONNET_MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: zodOutputFormat(FixSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: `${FIXES_SYSTEM}\n\n${SLIDER_GUIDE}`,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'The photo as it looks now (any edits already made are applied):' },
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: previewJpeg.replace(/^data:image\/\w+;base64,/, '') } },
            {
              type: 'text',
              text: `${
                geometry
                  ? `The photographer already cropped${Math.abs(geometry.angle) >= 0.05 ? ` and straightened it by ${geometry.angle.toFixed(1)}°` : ''}: the dark area outside the frame is cut off, and the horizon is judged after that rotation. Ignore anything in the dark area. Only suggest a crop if the current one clearly needs changing; a crop you suggest replaces theirs and is given relative to the whole photo (left ${geometry.crop.left.toFixed(3)}, top ${geometry.crop.top.toFixed(3)}, right ${geometry.crop.right.toFixed(3)}, bottom ${geometry.crop.bottom.toFixed(3)}, angle ${geometry.angle.toFixed(1)} now). `
                  : ''
              }What should be fixed? List the fixes, best first.`
            }
          ]
        }
      ]
    })
    this.onUsage('fixes', response.model ?? SONNET_MODEL, response.usage, photoPath)
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to review this photo.')
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')
    let n = 0
    return normalizeFixes(
      parsed.fixes.map((f) => ({ ...f, adjustments: listToAdjustments(f.adjustments) })),
      () => `fix-${Date.now().toString(36)}-${n++}`)
  }

  /** Rates a batch of photos (small previews, same order as given) with stars, a flag and a short reason (Sonnet). */
  async cull(previews: CullInput[], bursts: number[][] = []): Promise<Array<CullResult | null>> {
    const client = this.ensureClient()
    const content: Anthropic.Beta.BetaContentBlockParam[] = []
    previews.forEach((p, i) => {
      content.push({ type: 'text', text: `Photo ${i + 1}:${p.note ? ` (sharpness check: ${p.note})` : ''}` })
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.jpeg.replace(/^data:image\/\w+;base64,/, '') } })
    })
    const burstText = bursts
      .filter((b) => b.length > 1)
      .map((b) => `Photos ${b.map((i) => i + 1).join(', ')} are one burst: pick the best of them.`)
      .join('\n')
    content.push({ type: 'text', text: `${burstText ? burstText + '\n' : ''}Rate all ${previews.length} photos (index 1 to ${previews.length}).` })
    const response = await client.beta.messages.parse({
      model: SONNET_MODEL,
      max_tokens: 8000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low', format: zodOutputFormat(CullSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: CULL_SYSTEM,
      messages: [{ role: 'user', content }]
    })
    this.onUsage('culling', response.model ?? SONNET_MODEL, response.usage, previews[0]?.path)
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')
    const out: Array<CullResult | null> = previews.map(() => null)
    for (const r of parsed.photos) {
      const i = r.index - 1
      if (i >= 0 && i < out.length)
        out[i] = { stars: Math.max(1, Math.min(5, Math.round(r.stars))), flag: r.flag, reason: r.reason, issues: [...new Set(r.issues)], best: r.best_in_burst }
    }
    return out
  }

  /**
   * The colourist pass of auto colour: looks at the photo as shot and after the measured
   * correction, and returns refined whole-photo slider values plus where the skin is.
   */
  async autoCorrect(req: AutoCorrectRequest): Promise<AutoCorrectResult> {
    const client = this.ensureClient()
    const model = this.getModel() || DEFAULT_MODEL
    const b64 = (dataUrl: string) => dataUrl.replace(/^data:image\/\w+;base64,/, '')
    const content: Anthropic.Beta.BetaContentBlockParam[] = [
      { type: 'text', text: 'The photo as shot, with no adjustments:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(req.asShotJpeg) } }
    ]
    if (req.measuredJpeg && req.measured) {
      content.push(
        { type: 'text', text: `After the measured auto correction, which used these sliders: ${JSON.stringify(req.measured)}` },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(req.measuredJpeg) } }
      )
    }
    if (req.measurements) content.push({ type: 'text', text: `Measurements of the photo as shot:\n${req.measurements}` })
    content.push({ type: 'text', text: 'Return the final whole-photo slider values and the skin boxes.' })
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: zodOutputFormat(AutoSchema) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: `${AUTO_SYSTEM}\n\n${SLIDER_GUIDE}`,
      messages: [{ role: 'user', content }]
    })
    this.onUsage('auto-colour', response.model ?? model, response.usage, req.photoPath)
    if (response.stop_reason === 'refusal') throw new Error('Claude declined to correct this photo.')
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')
    const adjustments = clampAdjustments(listToAdjustments(parsed.adjustments))
    for (const k of Object.keys(adjustments) as Array<keyof Adjustments>) if (!adjustments[k]) delete adjustments[k]
    return {
      adjustments,
      explanation: parsed.explanation,
      skinBoxes: parsed.skin_boxes.map((b) => validBox(b)).filter((b): b is [number, number, number, number] => !!b).slice(0, 12)
    }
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
      pin.painted
        ? 'The photographer PAINTED the area to change with a brush (the red area in the second image): it is exactly the area meant, and it is final. Use selection "clicked", scope "local", never widen or move it. For generative edits, change only that painted area: leave every face, person and anything outside it exactly as it is (unless the painted area itself covers them and the request is about them).'
        : '',
      req.selectionCoverage !== undefined
        ? `The current selection covers ${Math.round(req.selectionCoverage * 100)}% of the photo${pin.selection ? ` (made as: ${pin.selection.kind})` : ' (made from the click alone)'}.${pin.maskEdited ? ' The photographer has since corrected it by hand: use selection "clicked" unless this comment asks to change the selected area.' : ''}`
        : '',
      `Current global sliders (already applied to the photo you see, along with any other pins; this pin's own previous values are not applied in the image): ${JSON.stringify(req.global)}`,
      pin.thread.length > 1 ? `Previous values for this pin (scope ${pin.scope}): ${JSON.stringify(pin.adjustments)}` : '',
      pin.gen
        ? `Previous generative request for this pin: ${JSON.stringify({ kind: pin.gen.kind, description: pin.gen.description, prompt: pin.gen.prompt, target: pin.gen.target, size: pin.gen.size, box: pin.gen.box })}`
        : '',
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
        { type: 'text', text: 'The current selection for this pin (highlighted, everything else dimmed):' },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(req.maskOverlayJpeg) } }
      )
    }
    content.push({ type: 'text', text: context })

    const model = this.getModel() || DEFAULT_MODEL
    const response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: zodOutputFormat(ResultSchema) },
      // If a safety classifier declines the request, the server retries on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: `${SYSTEM}\n\n${SLIDER_GUIDE}`,
      messages: [{ role: 'user', content }]
    })

    this.onUsage('comment', response.model ?? model, response.usage, req.photoPath)
    if (response.stop_reason === 'refusal') {
      throw new Error('Claude declined this request. Try rewording the comment.')
    }
    const parsed = response.parsed_output
    if (!parsed) throw new Error('Claude returned an answer the editor could not read. Please try again.')

    const adjustments = clampAdjustments(listToAdjustments(parsed.adjustments))
    // Drop zeros so the pin only stores what it changes.
    for (const k of Object.keys(adjustments) as Array<keyof typeof ADJUSTMENT_RANGES>) {
      if (!adjustments[k]) delete adjustments[k]
    }
    const pts = (a: number[][] | undefined, max: number): Array<[number, number]> =>
      (a ?? [])
        .filter((p) => p.length === 2 && p.every((v) => Number.isFinite(v)))
        .map((p) => [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))] as [number, number])
        .slice(0, max)
    const sel = parsed.selection
    const selection: SelectionSpec | undefined =
      sel && sel.kind !== 'clicked'
        ? { kind: sel.kind, include: pts(sel.include_points, 40), exclude: pts(sel.exclude_points, 20), box: validBox(sel.box) }
        : undefined
    return {
      selection: selection && (selection.kind === 'zone' || selection.kind === 'object' || selection.include.length) ? selection : undefined,
      scope: parsed.scope,
      adjustments,
      explanation: parsed.explanation,
      needsGenerative: parsed.needs_generative,
      generative:
        parsed.needs_generative && parsed.generative
          ? {
              kind: parsed.generative.kind,
              description: parsed.generative.description.trim() || 'Generated',
              prompt: parsed.generative.kind === 'paint' ? parsed.generative.prompt.trim() : undefined,
              target: parsed.generative.kind === 'paint' ? parsed.generative.target : undefined,
              size: Math.min(0.8, Math.max(0.02, parsed.generative.size || 0.15)),
              box: validBox(parsed.generative.box),
              keep:
                parsed.generative.kind === 'paint' && parsed.generative.target === 'background'
                  ? parsed.generative.keep_points
                      .filter((p) => p.length === 2 && p.every((v) => Number.isFinite(v)))
                      .map((p) => [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))] as [number, number])
                      .slice(0, 40)
                  : undefined
            }
          : undefined
    }
  }
}

/** Every structured-output schema sent to Claude, so tests can keep them under the API's grammar limits. */
export const OUTPUT_SCHEMAS = {
  comment: ResultSchema,
  autoColour: AutoSchema,
  suggestLook: SuggestSchema,
  cull: CullSchema,
  fixes: FixSchema
}
