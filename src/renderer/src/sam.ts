// Click-to-mask with Segment Anything 2.1, running locally in the app (no upload).
// The model (~50-90 MB) is downloaded from Hugging Face on first use and cached.

import { AutoProcessor, RawImage, Sam2Model, env, type Processor } from '@huggingface/transformers'

env.allowLocalModels = false

const MODEL_ID = 'onnx-community/sam2.1-hiera-small-ONNX'

type Loaded = { model: Sam2Model; processor: Processor }
let loading: Promise<Loaded> | null = null

async function load(): Promise<Loaded> {
  if (!loading) {
    loading = (async () => {
      const gpu = typeof navigator !== 'undefined' && 'gpu' in navigator
      const model = (await Sam2Model.from_pretrained(MODEL_ID, {
        device: gpu ? 'webgpu' : 'wasm',
        dtype: gpu
          ? { vision_encoder: 'fp16', prompt_encoder_mask_decoder: 'fp32' }
          : { vision_encoder: 'q8', prompt_encoder_mask_decoder: 'fp32' }
      })) as Sam2Model
      const processor = (await AutoProcessor.from_pretrained(MODEL_ID)) as Processor
      return { model, processor }
    })().catch((e) => {
      loading = null
      throw e
    })
  }
  return loading
}

/** Start downloading the model in the background so the first click is quick. */
export function warmUp(): void {
  load().catch(() => undefined)
}

interface Embedded {
  key: string
  image: RawImage
  inputs: Record<string, unknown>
  embeddings: Record<string, unknown>
}
let cached: Embedded | null = null

async function embed(key: string, canvas: HTMLCanvasElement): Promise<Embedded> {
  if (cached?.key === key) return cached
  const { model, processor } = await load()
  const image = RawImage.fromCanvas(canvas).rgb()
  const inputs = (await processor(image)) as Record<string, unknown>
  const embeddings = await model.get_image_embeddings(inputs as never)
  cached = { key, image, inputs, embeddings }
  return cached
}

/**
 * Segment the object at a point. Returns a 0..1 mask the size of `canvas`.
 * `key` identifies the image so its (expensive) embedding is computed once per photo.
 */
export async function segmentAt(key: string, canvas: HTMLCanvasElement, x: number, y: number): Promise<Float32Array> {
  const { model, processor } = await load()
  const e = await embed(key, canvas)
  const w = canvas.width
  const h = canvas.height
  const px = x * w
  const py = y * h

  // SAM2 processors expect [batch, objects, points, 2]; older layouts use [batch, points, 2].
  const attempts: Array<{ input_points: unknown; input_labels: unknown }> = [
    { input_points: [[[[px, py]]]], input_labels: [[[1]]] },
    { input_points: [[[px, py]]], input_labels: [[1]] }
  ]
  let lastErr: unknown
  for (const a of attempts) {
    try {
      const prompt = (await processor(e.image, a)) as Record<string, unknown>
      const out = (await model({ ...prompt, ...e.embeddings } as never)) as {
        pred_masks: unknown
        iou_scores: { data: Float32Array }
      }
      const masks = (await (processor as unknown as {
        post_process_masks: (m: unknown, o: unknown, r: unknown) => Promise<Array<{ data: Uint8Array; dims: number[] }>>
      }).post_process_masks(out.pred_masks, prompt.original_sizes, prompt.reshaped_input_sizes))[0]
      const scores = out.iou_scores.data
      let best = 0
      for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i
      const plane = w * h
      const res = new Float32Array(plane)
      const src = masks.data
      const offset = best * plane
      for (let i = 0; i < plane; i++) res[i] = src[offset + i] ? 1 : 0
      return res
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

/**
 * Segment one or more subjects (people) from points spread over them, for "replace the
 * background". All points are given to the model together as one object, and the masks of
 * the points on their own are added, so a whole person is found even where one prompt only
 * picks up the sweater. Returns a 0..1 mask the size of `canvas`.
 */
export async function segmentSubjects(key: string, canvas: HTMLCanvasElement, points: Array<[number, number]>): Promise<Float32Array> {
  const { model, processor } = await load()
  const e = await embed(key, canvas)
  const w = canvas.width
  const h = canvas.height
  const out = new Float32Array(w * h)
  const pts = points.map(([x, y]) => [x * w, y * h])
  const run = async (group: number[][]) => {
    const attempts: Array<{ input_points: unknown; input_labels: unknown }> = [
      { input_points: [[group]], input_labels: [[group.map(() => 1)]] },
      { input_points: [group], input_labels: [group.map(() => 1)] }
    ]
    for (const a of attempts) {
      try {
        const prompt = (await processor(e.image, a)) as Record<string, unknown>
        const res = (await model({ ...prompt, ...e.embeddings } as never)) as { pred_masks: unknown; iou_scores: { data: Float32Array } }
        const masks = (await (processor as unknown as {
          post_process_masks: (m: unknown, o: unknown, r: unknown) => Promise<Array<{ data: Uint8Array; dims: number[] }>>
        }).post_process_masks(res.pred_masks, prompt.original_sizes, prompt.reshaped_input_sizes))[0]
        const scores = res.iou_scores.data
        let best = 0
        for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i
        const plane = w * h
        for (let i = 0; i < plane; i++) if (masks.data[best * plane + i]) out[i] = 1
        return true
      } catch {
        /* try the other layout */
      }
    }
    return false
  }
  const together = await run(pts)
  for (const p of pts) await run([p])
  if (!together && !out.some((v) => v > 0)) throw new Error('Could not find the person to keep.')
  return out
}

/** Fallback when the segmentation model is unavailable: a soft circle around the click. */
export function radialMask(w: number, h: number, x: number, y: number, radiusFrac = 0.12): Float32Array {
  const out = new Float32Array(w * h)
  const r = radiusFrac * Math.max(w, h)
  const cx = x * w
  const cy = y * h
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const d = Math.hypot(i - cx, j - cy) / r
      out[j * w + i] = d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d)
    }
  }
  return out
}
