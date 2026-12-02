// Building a pin's selection (mask): from a click, or from the area Claude says the comment is
// about (a whole person, the background, the sky), and cleaning its edges up.
//
// The segmentation model's outline is coarse, so every selection goes through refine: specks
// dropped, pinholes filled, and the edge snapped onto the photo's real edges (hair, branches,
// shoulders) off the UI thread.

import type { SelectionSpec } from '@shared/types'
import { cleanMask, coverage, invertMask, refineEdges } from '@shared/maskOps'
import { regionMask } from './generative'
import { segment, segmentSubjects, type SamPoint } from './sam'

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, (m: Float32Array) => void>()

function getWorker(): Worker | null {
  if (worker) return worker
  try {
    worker = new Worker(new URL('./maskWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<{ id: number; mask: Float32Array }>) => {
      waiting.get(e.data.id)?.(e.data.mask)
      waiting.delete(e.data.id)
    }
    return worker
  } catch {
    return null
  }
}

/** Clean up and refine a selection's edges against the photo (`rgba`, same size). */
export function refine(
  mask: Float32Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  { strength = 1, keep = [] as Array<[number, number]> } = {}
): Promise<Float32Array> {
  const wk = getWorker()
  if (!wk) return Promise.resolve(refineEdges(cleanMask(mask, w, h, { keep }), rgba, w, h, strength))
  const id = ++seq
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    const m = new Float32Array(mask)
    const px = new Uint8ClampedArray(rgba)
    wk.postMessage({ id, mask: m, rgba: px, w, h, strength, keep }, [m.buffer, px.buffer])
  })
}

export interface SelectionContext {
  /** Identifies the photo (for the model's cached embedding). */
  key: string
  /** The working-size photo the masks are made at. */
  canvas: HTMLCanvasElement
  /** Its pixels (unedited). */
  rgba: Uint8ClampedArray
  /** URL of the photo's preview (for colour-based zones). */
  photoUrl: string
  /** The pin's click, 0..1. */
  x: number
  y: number
}

const KIND_LABEL: Record<SelectionSpec['kind'], string> = {
  object: 'the whole thing you clicked',
  people: 'the people',
  background: 'everything except the people',
  zone: 'the whole zone'
}

/** Words for the selection, for the pin's thread: "everything except the people (62% of the photo)". */
export function describeSelection(kind: SelectionSpec['kind'] | 'click', mask: Float32Array): string {
  const pct = Math.max(1, Math.round(coverage(mask) * 100))
  return `${kind === 'click' ? 'what you clicked' : KIND_LABEL[kind]} (${pct}% of the photo)`
}

/** Make the selection Claude asked for. Throws when the model can't find what it needs. */
export async function buildSelection(spec: SelectionSpec, ctx: SelectionContext): Promise<Float32Array> {
  const { canvas, rgba, key, x, y } = ctx
  const w = canvas.width
  const h = canvas.height
  const pos = (p: [number, number]): SamPoint => ({ x: p[0], y: p[1], positive: true })
  const neg = (p: [number, number]): SamPoint => ({ x: p[0], y: p[1], positive: false })
  switch (spec.kind) {
    case 'object': {
      const s = await segment(key, canvas, [{ x, y, positive: true }, ...spec.include.map(pos), ...spec.exclude.map(neg)], spec.box)
      return refine(s.masks[s.best], rgba, w, h, { keep: [[x, y], ...spec.include] })
    }
    case 'people': {
      const pts = spec.include.length ? spec.include : [[x, y] as [number, number]]
      const m = await segmentSubjects(key, canvas, pts, spec.exclude)
      return refine(m, rgba, w, h, { keep: pts })
    }
    case 'background': {
      if (!spec.include.length) throw new Error('Claude didn’t mark the people to leave out.')
      const people = await segmentSubjects(key, canvas, spec.include, spec.exclude)
      // Fill gaps inside a person (a dark patch of hair the model missed) before inverting, so
      // the background edit never lands on them.
      const solid = cleanMask(people, w, h, { holeFrac: 0.003, keep: spec.include })
      const edge = await refine(solid, rgba, w, h, { keep: spec.include })
      return invertMask(edge)
    }
    case 'zone': {
      const m = await regionMask(ctx.photoUrl, w, h, x, y, spec.box)
      // Things marked to stay out of the zone (a person against the sky) are cut out of it.
      let out = m
      if (spec.exclude.length) {
        const keepOut = await segmentSubjects(key, canvas, spec.exclude).catch(() => null)
        if (keepOut) {
          out = new Float32Array(m)
          for (let i = 0; i < out.length; i++) out[i] = Math.min(out[i], 1 - keepOut[i])
        }
      }
      return refine(out, rgba, w, h, { keep: [[x, y]] })
    }
  }
}
