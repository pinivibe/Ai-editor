// Runs the heavier selection clean-up (edge refinement) off the UI thread.
import { cleanMask, refineEdges } from '../../shared/maskOps'

interface Job {
  id: number
  mask: Float32Array
  rgba: Uint8ClampedArray
  w: number
  h: number
  strength: number
  keep: Array<[number, number]>
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, mask, rgba, w, h, strength, keep } = e.data
  let out = cleanMask(mask, w, h, { keep })
  out = refineEdges(out, rgba, w, h, strength)
  ;(self as unknown as Worker).postMessage({ id, mask: out }, [out.buffer])
}
