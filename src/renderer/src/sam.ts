// Click-to-mask with Segment Anything 2.1, running locally in the app (no upload).
// The model is downloaded from Hugging Face on first use and cached. We use the "base plus"
// size (clearly better outlines than "small"), and fall back to "small" if it can't load.
//
// Selections come back soft (the model's confidence, 0..1) rather than cut at 50%, and the
// model offers three candidates per prompt (a part, a bigger part, the whole thing), so the
// photographer can step between them with Smaller / Bigger.

import { AutoProcessor, RawImage, Sam2Model, env, type Processor } from '@huggingface/transformers'

env.allowLocalModels = false

const MODELS = ['onnx-community/sam2.1-hiera-base-plus-ONNX', 'onnx-community/sam2.1-hiera-small-ONNX']

type Loaded = { model: Sam2Model; processor: Processor }
let loading: Promise<Loaded> | null = null

async function loadOne(id: string): Promise<Loaded> {
  const gpu = typeof navigator !== 'undefined' && 'gpu' in navigator
  const model = (await Sam2Model.from_pretrained(id, {
    device: gpu ? 'webgpu' : 'wasm',
    dtype: gpu
      ? { vision_encoder: 'fp16', prompt_encoder_mask_decoder: 'fp32' }
      : { vision_encoder: 'q8', prompt_encoder_mask_decoder: 'fp32' }
  })) as Sam2Model
  const processor = (await AutoProcessor.from_pretrained(id)) as Processor
  return { model, processor }
}

async function load(): Promise<Loaded> {
  if (!loading) {
    loading = (async () => {
      let lastErr: unknown
      for (const id of MODELS) {
        try {
          return await loadOne(id)
        } catch (err) {
          console.warn(`Segmentation model ${id} unavailable`, err)
          lastErr = err
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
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
  embeddings: Record<string, unknown>
}
let cached: Embedded | null = null

async function embed(key: string, canvas: HTMLCanvasElement): Promise<Embedded> {
  const k = `${key}\n${canvas.width}x${canvas.height}`
  if (cached?.key === k) return cached
  const { model, processor } = await load()
  const image = RawImage.fromCanvas(canvas).rgb()
  const inputs = (await processor(image)) as Record<string, unknown>
  const embeddings = await model.get_image_embeddings(inputs as never)
  cached = { key: k, image, embeddings }
  return cached
}

export interface SamPoint {
  /** 0..1 of the photo. */
  x: number
  y: number
  /** true = part of the selection, false = keep this out. */
  positive: boolean
}

export interface Segmentation {
  /** Soft 0..1 masks the size of the canvas, smallest to largest. */
  masks: Float32Array[]
  /** The model's confidence in each, same order. */
  scores: number[]
  /** Index of the model's most confident candidate. */
  best: number
}

type PostProcess = (m: unknown, o: unknown, r: unknown, opts?: { binarize?: boolean }) => Promise<Array<{ data: Float32Array; dims: number[] }>>

/**
 * Segment with any mix of include / exclude points and an optional box ([l, t, r, b] in 0..1).
 * Returns the model's candidates as soft masks, smallest first.
 */
export async function segment(key: string, canvas: HTMLCanvasElement, points: SamPoint[], box?: [number, number, number, number]): Promise<Segmentation> {
  const { model, processor } = await load()
  const e = await embed(key, canvas)
  const w = canvas.width
  const h = canvas.height
  const pts = points.map((p) => [p.x * w, p.y * h])
  const labels = points.map((p) => (p.positive ? 1 : 0))
  const boxes = box ? [[[box[0] * w, box[1] * h, box[2] * w, box[3] * h]]] : undefined
  // SAM2 processors expect [batch, objects, points, 2]; older layouts use [batch, points, 2].
  const attempts: Array<Record<string, unknown>> = pts.length
    ? [
        { input_points: [[pts]], input_labels: [[labels]], ...(boxes ? { input_boxes: boxes } : {}) },
        { input_points: [pts], input_labels: [labels], ...(boxes ? { input_boxes: boxes } : {}) }
      ]
    : [{ input_boxes: boxes }]
  let lastErr: unknown
  for (const a of attempts) {
    try {
      const prompt = (await processor(e.image, a)) as Record<string, unknown>
      const out = (await model({ ...prompt, ...e.embeddings } as never)) as { pred_masks: unknown; iou_scores: { data: Float32Array } }
      const post = (processor as unknown as { post_process_masks: PostProcess }).post_process_masks.bind(processor)
      const logits = (await post(out.pred_masks, prompt.original_sizes, prompt.reshaped_input_sizes, { binarize: false }))[0]
      const plane = w * h
      const count = Math.max(1, Math.floor(logits.data.length / plane))
      const cands: Array<{ mask: Float32Array; score: number; area: number }> = []
      for (let c = 0; c < count; c++) {
        const mask = new Float32Array(plane)
        let area = 0
        const off = c * plane
        for (let i = 0; i < plane; i++) {
          // Logits to probability, slightly sharpened so the edge stays defined.
          const v = 1 / (1 + Math.exp(-2 * logits.data[off + i]))
          mask[i] = v
          if (v >= 0.5) area++
        }
        cands.push({ mask, score: out.iou_scores.data[c] ?? 0, area })
      }
      let bestScore = -Infinity
      let bestMask: Float32Array | null = null
      for (const c of cands) if (c.area > 0 && c.score > bestScore) { bestScore = c.score; bestMask = c.mask }
      const sorted = cands.filter((c) => c.area > 0).sort((a, b) => a.area - b.area)
      if (!sorted.length) return { masks: [new Float32Array(plane)], scores: [0], best: 0 }
      // Drop near-duplicates (candidates that are almost the same size).
      const kept: typeof sorted = []
      for (const c of sorted) if (!kept.length || c.area > kept[kept.length - 1].area * 1.08) kept.push(c)
      if (bestMask && !kept.some((k) => k.mask === bestMask)) {
        const twin = sorted.find((c) => c.mask === bestMask)!
        const j = kept.findIndex((k) => Math.abs(k.area - twin.area) <= twin.area * 0.08)
        if (j >= 0) kept[j] = twin
      }
      const best = Math.max(0, kept.findIndex((k) => k.mask === bestMask))
      return { masks: kept.map((k) => k.mask), scores: kept.map((k) => k.score), best }
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
}

/** The most likely object at a point (soft 0..1 mask the size of `canvas`). */
export async function segmentAt(key: string, canvas: HTMLCanvasElement, x: number, y: number): Promise<Float32Array> {
  const s = await segment(key, canvas, [{ x, y, positive: true }])
  return s.masks[s.best]
}

/**
 * Segment one or more subjects (people) from points spread over them, for "replace the
 * background" and background / people selections. All points go to the model together, and
 * each point is also run on its own (taking the largest candidate, the whole person rather
 * than their sweater), and the results are added. `exclude` points stay out of every run.
 */
export async function segmentSubjects(
  key: string,
  canvas: HTMLCanvasElement,
  points: Array<[number, number]>,
  exclude: Array<[number, number]> = []
): Promise<Float32Array> {
  const w = canvas.width
  const h = canvas.height
  const out = new Float32Array(w * h)
  const neg: SamPoint[] = exclude.map(([x, y]) => ({ x, y, positive: false }))
  const add = (m: Float32Array) => {
    for (let i = 0; i < out.length; i++) if (m[i] > out[i]) out[i] = m[i]
  }
  let ok = false
  let jointArea = 1
  try {
    const all = await segment(key, canvas, [...points.map(([x, y]) => ({ x, y, positive: true })), ...neg])
    add(all.masks[all.best])
    jointArea = fraction(all.masks[all.best]) || 1
    ok = true
  } catch (err) {
    console.warn('Subject segmentation (all points) failed', err)
  }
  for (const [x, y] of points) {
    try {
      const one = await segment(key, canvas, [{ x, y, positive: true }, ...neg])
      // The largest candidate is the whole person, but never one that swallows much more than
      // all the subjects together (it has leaked into the scene).
      const cap = Math.min(0.85, jointArea < 1 ? jointArea * 1.3 + 0.02 : 0.85)
      let pick = one.masks.length - 1
      while (pick > 0 && fraction(one.masks[pick]) > cap) pick--
      add(one.masks[pick])
      ok = true
    } catch {
      /* the joint run may still have found them */
    }
  }
  if (!ok || !out.some((v) => v >= 0.5)) throw new Error('Could not find the person to keep.')
  return out
}

function fraction(m: Float32Array): number {
  let s = 0
  for (let i = 0; i < m.length; i++) if (m[i] >= 0.5) s++
  return s / m.length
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
