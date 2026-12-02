// Full-resolution tiles of the edited photo, made one at a time so the screen keeps up, and kept
// as GPU bitmaps so zooming and panning only redraw them.

export type RegionRender = (u0: number, v0: number, u1: number, v1: number, w: number, h: number) => Promise<ImageData | null>

export interface Tile {
  bmp: ImageBitmap
  key: string
}

export class TileCache {
  private tiles = new Map<number, Tile>()
  private busy = false
  private retryAt = 0
  private dead = false

  constructor(
    readonly fullW: number,
    readonly fullH: number,
    readonly size = 256,
    /** Extra photo pixels rendered around each tile so sharpening has no seams. */
    readonly pad = 4
  ) {}

  get(tx: number, ty: number): Tile | undefined {
    return this.tiles.get(tx * 65536 + ty)
  }

  /**
   * Start making the first tile in `wanted` (most useful first) that isn't made with `key` yet.
   * `done` is called when it's ready (or when it's worth trying again).
   */
  pump(wanted: Array<{ tx: number; ty: number }>, key: string, render: RegionRender, done: () => void): void {
    if (this.busy || this.dead || Date.now() < this.retryAt) return
    const next = wanted.find((t) => this.get(t.tx, t.ty)?.key !== key)
    if (!next) return
    this.busy = true
    this.make(next.tx, next.ty, key, render)
      .then((ok) => {
        // The photo isn't ready yet: try again shortly rather than spin.
        if (!ok) this.retryAt = Date.now() + 250
      })
      .catch(() => {
        this.retryAt = Date.now() + 1000
      })
      .finally(() => {
        this.busy = false
        if (this.dead) return
        const wait = this.retryAt - Date.now()
        if (wait > 0) setTimeout(done, wait)
        else done()
      })
  }

  /** New edits: try again at once even if the last attempt failed. */
  poke(): void {
    this.retryAt = 0
  }

  private async make(tx: number, ty: number, key: string, render: RegionRender): Promise<boolean> {
    const { fullW, fullH, size, pad } = this
    const x0 = tx * size
    const y0 = ty * size
    const x1 = Math.min(fullW, x0 + size)
    const y1 = Math.min(fullH, y0 + size)
    const px0 = Math.max(0, x0 - pad)
    const py0 = Math.max(0, y0 - pad)
    const px1 = Math.min(fullW, x1 + pad)
    const py1 = Math.min(fullH, y1 + pad)
    const img = await render(px0 / fullW, py0 / fullH, px1 / fullW, py1 / fullH, px1 - px0, py1 - py0)
    if (!img || this.dead) return false
    const bmp = await createImageBitmap(img, x0 - px0, y0 - py0, x1 - x0, y1 - y0)
    if (this.dead) {
      bmp.close()
      return true
    }
    const id = tx * 65536 + ty
    this.tiles.get(id)?.bmp.close()
    this.tiles.set(id, { bmp, key })
    return true
  }

  dispose(): void {
    this.dead = true
    for (const t of this.tiles.values()) t.bmp.close()
    this.tiles.clear()
  }
}
