// Free, local checks for culling: how sharp each photo is, and which photos were taken as one
// burst (the same moment shot several times), so only the best of each needs a look.

export interface PhotoStats {
  /** Tiny brightness-normalised greyscale thumbnail (SIG_W x SIG_H), for finding bursts. */
  sig: Float32Array
  /** Detail in the sharpest part of the photo (the subject is usually what's in focus). */
  sharp: number
}

export const SIG_W = 32
export const SIG_H = 24

const gray = (d: Uint8ClampedArray, i: number) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]

/** Sharpness of a greyscale image: Laplacian energy of the sharpest tiles (top 10% of a 6 x 6 grid). */
export function sharpness(g: Float32Array, w: number, h: number): number {
  const T = 6
  const tiles = new Float64Array(T * T)
  const counts = new Float64Array(T * T)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const lap = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]
      const t = Math.min(T - 1, Math.floor((y / h) * T)) * T + Math.min(T - 1, Math.floor((x / w) * T))
      tiles[t] += lap * lap
      counts[t]++
    }
  const v = Array.from(tiles, (s, i) => (counts[i] ? s / counts[i] : 0)).sort((a, b) => b - a)
  const top = v.slice(0, Math.max(1, Math.round(v.length * 0.1)))
  return Math.sqrt(top.reduce((a, b) => a + b, 0) / top.length)
}

/** Brightness-normalised small thumbnail from RGBA pixels at SIG_W x SIG_H. */
export function signature(d: Uint8ClampedArray): Float32Array {
  const n = SIG_W * SIG_H
  const out = new Float32Array(n)
  let mean = 0
  for (let i = 0; i < n; i++) mean += out[i] = gray(d, i)
  mean /= n
  let sd = 0
  for (let i = 0; i < n; i++) sd += (out[i] - mean) ** 2
  sd = Math.sqrt(sd / n) || 1
  for (let i = 0; i < n; i++) out[i] = (out[i] - mean) / sd
  return out
}

/** Stats for one photo, from its preview image. */
export function analyzeImage(img: CanvasImageSource & { width: number; height: number }): PhotoStats {
  const s = document.createElement('canvas')
  s.width = SIG_W
  s.height = SIG_H
  const sctx = s.getContext('2d', { willReadFrequently: true })!
  sctx.drawImage(img, 0, 0, SIG_W, SIG_H)
  const sig = signature(sctx.getImageData(0, 0, SIG_W, SIG_H).data)
  // Sharpness at a fixed size, so photos of different resolutions compare fairly.
  const scale = 768 / Math.max(img.width, img.height)
  const w = Math.max(8, Math.round(img.width * scale))
  const h = Math.max(8, Math.round(img.height * scale))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  const g = new Float32Array(w * h)
  for (let i = 0; i < g.length; i++) g[i] = gray(d, i)
  return { sig, sharp: sharpness(g, w, h) }
}

/** How different two signatures are (0 = the same picture). */
export function difference(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i])
  return s / a.length
}

/**
 * Group photos (in shooting order) into bursts: neighbours that look almost the same.
 * Returns a group number per photo; photos on their own get -1.
 */
export function groupBursts(stats: PhotoStats[], threshold = 0.32): number[] {
  const out = stats.map(() => -1)
  let group = -1
  for (let i = 1; i < stats.length; i++) {
    if (difference(stats[i - 1].sig, stats[i].sig) < threshold) {
      if (out[i - 1] < 0) out[i - 1] = ++group
      out[i] = out[i - 1]
    }
  }
  return out
}

/** Photos much softer than the rest of the shoot (and soft in absolute terms) count as blurry. */
export function blurryFlags(stats: PhotoStats[]): boolean[] {
  const sorted = stats.map((s) => s.sharp).sort((a, b) => a - b)
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
  return stats.map((s) => s.sharp < 4 || (stats.length >= 3 && s.sharp < median * 0.4))
}

/** Split work into batches of at most `max` photos, keeping each burst together where it fits. */
export function burstBatches(groups: number[], max = 8): number[][] {
  const units: number[][] = []
  for (let i = 0; i < groups.length; i++) {
    const last = units[units.length - 1]
    if (groups[i] >= 0 && last && groups[last[0]] === groups[i] && last.length < max) last.push(i)
    else units.push([i])
  }
  const batches: number[][] = []
  for (const u of units) {
    const last = batches[batches.length - 1]
    if (last && last.length + u.length <= max) last.push(...u)
    else batches.push([...u])
  }
  return batches
}
