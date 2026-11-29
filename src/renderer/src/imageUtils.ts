// Canvas helpers for masks and the images we send to Claude.

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not load the preview for this photo.'))
    img.src = url
  })
}

/** Draw an image into a canvas no larger than `maxEdge` on its long side. */
export function toCanvas(img: CanvasImageSource & { width: number; height: number }, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(img.width * scale))
  c.height = Math.max(1, Math.round(img.height * scale))
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, c.width, c.height)
  return c
}

function maskToCanvas(mask: Float32Array, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const id = ctx.createImageData(w, h)
  for (let i = 0; i < mask.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, mask[i])) * 255)
    id.data[i * 4] = v
    id.data[i * 4 + 1] = v
    id.data[i * 4 + 2] = v
    id.data[i * 4 + 3] = 255
  }
  ctx.putImageData(id, 0, 0)
  return c
}

export function maskToPng(mask: Float32Array, w: number, h: number): string {
  return maskToCanvas(mask, w, h).toDataURL('image/png')
}

export async function pngToMask(dataUrl: string, w: number, h: number): Promise<Float32Array> {
  const img = await loadImage(dataUrl)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  const d = ctx.getImageData(0, 0, w, h).data
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] / 255
  return out
}

/** Blur a mask by `featherFrac` of the long edge so edits blend in smoothly. */
export function featherMask(mask: Float32Array, w: number, h: number, featherFrac: number): Float32Array {
  const radius = featherFrac * Math.max(w, h)
  if (radius < 0.5) return mask
  const src = maskToCanvas(mask, w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.filter = `blur(${radius.toFixed(1)}px)`
  ctx.drawImage(src, 0, 0)
  const d = ctx.getImageData(0, 0, w, h).data
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] / 255
  return out
}

/**
 * Draw a mask so the edit blends into a wider area: full strength inside the selection, then a
 * smooth fade out over `blend` (fraction of the long edge), instead of stopping at the edge.
 * Done on the GPU: twice a wide blur added together (1 at the edge, fading outward), lightened
 * with a slightly softened copy of the selection itself.
 */
function drawBlend(ctx: CanvasRenderingContext2D, src: CanvasImageSource, w: number, h: number, blend: number): void {
  const long = Math.max(w, h)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, w, h)
  const r = blend * long
  if (r >= 0.5) {
    ctx.globalCompositeOperation = 'lighter'
    ctx.filter = `blur(${r.toFixed(1)}px)`
    ctx.drawImage(src, 0, 0, w, h)
    ctx.drawImage(src, 0, 0, w, h)
  }
  ctx.globalCompositeOperation = 'lighten'
  ctx.filter = `blur(${Math.max(0.5, Math.min(r, 0.002 * long)).toFixed(1)}px)`
  ctx.drawImage(src, 0, 0, w, h)
  // The selection itself stays full strength, also where a blur would read past the image
  // edge (transparent there) and weaken it at borders and corners.
  ctx.filter = 'none'
  ctx.drawImage(src, 0, 0, w, h)
  ctx.globalCompositeOperation = 'source-over'
}

/** Mask with a soft fade into its surroundings (see drawBlend), same size. */
export function blendMask(mask: Float32Array, w: number, h: number, blend: number): Float32Array {
  const src = maskToCanvas(mask, w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  drawBlend(ctx, src, w, h, blend)
  const d = ctx.getImageData(0, 0, w, h).data
  const out = new Float32Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] / 255
  return out
}

/**
 * Upscale a preview-resolution mask for the full-quality export. The blur is applied at the
 * target size so edges stay smooth instead of blocky. Photoshop resizes to the exact pixel
 * size of the raw render if it differs.
 */
export async function exportMaskPng(maskPng: string, featherFrac: number, fullW: number, fullH: number): Promise<string> {
  const maxEdge = 8192
  const scale = Math.min(1, maxEdge / Math.max(fullW, fullH))
  const w = Math.round(fullW * scale)
  const h = Math.round(fullH * scale)
  const img = await loadImage(maskPng)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  drawBlend(ctx, img, w, h, featherFrac)
  return c.toDataURL('image/png')
}

/** JPEG of the photo for Claude, with the clicked point marked by a red ring. */
export function annotatedJpeg(photo: HTMLCanvasElement, x: number, y: number, maxEdge = 1568): string {
  const c = toCanvas(photo, maxEdge)
  const ctx = c.getContext('2d')!
  const r = Math.max(10, Math.max(c.width, c.height) * 0.018)
  ctx.lineWidth = Math.max(3, r * 0.25)
  ctx.strokeStyle = '#ff2a2a'
  ctx.beginPath()
  ctx.arc(x * c.width, y * c.height, r, 0, Math.PI * 2)
  ctx.stroke()
  return c.toDataURL('image/jpeg', 0.9)
}

/** JPEG showing the masked region bright and everything else dimmed. */
export function maskOverlayJpeg(photo: HTMLCanvasElement, mask: Float32Array, mw: number, mh: number, maxEdge = 1024): string {
  const c = toCanvas(photo, maxEdge)
  const ctx = c.getContext('2d')!
  const m = maskToCanvas(mask, mw, mh)
  const mc = document.createElement('canvas')
  mc.width = c.width
  mc.height = c.height
  mc.getContext('2d')!.drawImage(m, 0, 0, c.width, c.height)
  const md = mc.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
  const id = ctx.getImageData(0, 0, c.width, c.height)
  for (let i = 0; i < c.width * c.height; i++) {
    const w = md[i * 4] / 255
    const k = 0.25 + 0.75 * w
    id.data[i * 4] = id.data[i * 4] * k + (1 - w) * 10
    id.data[i * 4 + 1] = id.data[i * 4 + 1] * k + (1 - w) * 10
    id.data[i * 4 + 2] = id.data[i * 4 + 2] * k + (1 - w) * 40
  }
  ctx.putImageData(id, 0, 0)
  return c.toDataURL('image/jpeg', 0.85)
}

/** Intersection of soft masks (multiply), used for layers where several pins overlap. */
export async function multiplyMaskPngs(pngs: string[]): Promise<string> {
  const imgs = await Promise.all(pngs.map(loadImage))
  const c = document.createElement('canvas')
  c.width = imgs[0].naturalWidth
  c.height = imgs[0].naturalHeight
  const ctx = c.getContext('2d')!
  ctx.drawImage(imgs[0], 0, 0)
  ctx.globalCompositeOperation = 'multiply'
  for (const img of imgs.slice(1)) ctx.drawImage(img, 0, 0, c.width, c.height)
  return c.toDataURL('image/png')
}

/** Resample a mask to a different size (bilinear), used for the low-res drag preview. */
export function resampleMask(mask: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh)
  const fx = sw / dw
  const fy = sh / dh
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5))
    const y0 = Math.floor(sy)
    const y1 = Math.min(sh - 1, y0 + 1)
    const ty = sy - y0
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5))
      const x0 = Math.floor(sx)
      const x1 = Math.min(sw - 1, x0 + 1)
      const tx = sx - x0
      const top = mask[y0 * sw + x0] * (1 - tx) + mask[y0 * sw + x1] * tx
      const bot = mask[y1 * sw + x0] * (1 - tx) + mask[y1 * sw + x1] * tx
      out[y * dw + x] = top * (1 - ty) + bot * ty
    }
  }
  return out
}
