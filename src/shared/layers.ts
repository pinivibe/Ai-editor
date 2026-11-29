// Plans the layer stack for a full-quality render.
//
// Each local pin is rendered by Camera Raw as its own variant (global + that pin) and masked
// in Photoshop. Where pins overlap, a plain stack would let the top pin hide the ones below,
// so we add extra layers for each overlapping combination (global + all of those pins),
// masked by the intersection of their masks. Layers are ordered singles, then pairs, then
// triples, so every overlap shows all of its edits, matching the on-screen preview.

export interface PlannedLayer {
  pinIds: string[]
}

export function planLayers(pinIds: string[], overlaps: (a: string, b: string) => boolean, maxOrder = 3): PlannedLayer[] {
  const out: PlannedLayer[] = pinIds.map((id) => ({ pinIds: [id] }))
  let frontier: string[][] = pinIds.map((id) => [id])
  for (let order = 2; order <= maxOrder; order++) {
    const next: string[][] = []
    for (const combo of frontier) {
      const last = pinIds.indexOf(combo[combo.length - 1])
      for (let k = last + 1; k < pinIds.length; k++) {
        const cand = pinIds[k]
        if (combo.every((c) => overlaps(c, cand))) next.push([...combo, cand])
      }
    }
    out.push(...next.map((pinIds) => ({ pinIds })))
    frontier = next
  }
  return out
}

/** True when two 0..1 masks share more than `minFrac` of the image. */
export function masksOverlap(a: Float32Array, b: Float32Array, minFrac = 0.001): boolean {
  let shared = 0
  const n = Math.min(a.length, b.length)
  const need = n * minFrac
  for (let i = 0; i < n; i++) {
    shared += Math.min(a[i], b[i])
    if (shared > need) return true
  }
  return false
}
