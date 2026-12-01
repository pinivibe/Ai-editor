// Crop, straighten and lens corrections.
//
// The angle rotates the photo (degrees, positive = clockwise). After rotating, the frame is
// trimmed to the largest rectangle of the original's proportions that has no empty corners
// (the "inscribed" frame), and the crop rectangle is given in 0..1 of that frame. Masks and
// AI edits are drawn on the uncropped photo, so the crop is applied last, at export.

export interface CropRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Geometry {
  angle: number
  crop: CropRect
  /** Width / height the crop is locked to, or undefined for free. */
  aspect?: number
}

export interface LensFixes {
  /** Camera Raw lens profile corrections (vignetting, and distortion when there are no point edits). */
  profile: boolean
  /** Remove chromatic aberration (colour fringes on high-contrast edges). */
  chromatic: boolean
}

export const FULL_CROP: CropRect = { left: 0, top: 0, right: 1, bottom: 1 }

export const isIdentity = (g?: Geometry): boolean =>
  !g || (Math.abs(g.angle) < 0.01 && g.crop.left <= 0 && g.crop.top <= 0 && g.crop.right >= 1 && g.crop.bottom >= 1)

/** Scale of the inscribed frame relative to the original (1 when not rotated). */
export function inscribedScale(w: number, h: number, angleDeg: number): number {
  const t = (Math.abs(angleDeg) * Math.PI) / 180
  const c = Math.cos(t)
  const s = Math.sin(t)
  return Math.min(w / (w * c + h * s), h / (w * s + h * c))
}

/**
 * The four corners of the crop, in 0..1 coordinates of the original (unrotated) photo, in
 * order top-left, top-right, bottom-right, bottom-left. Used to draw the crop on the photo.
 */
export function cropCorners(w: number, h: number, g: Geometry): Array<[number, number]> {
  const k = inscribedScale(w, h, g.angle)
  const fw = w * k
  const fh = h * k
  const t = (-g.angle * Math.PI) / 180 // back from the rotated view into the photo
  const c = Math.cos(t)
  const s = Math.sin(t)
  const pts: Array<[number, number]> = [
    [g.crop.left, g.crop.top],
    [g.crop.right, g.crop.top],
    [g.crop.right, g.crop.bottom],
    [g.crop.left, g.crop.bottom]
  ]
  return pts.map(([u, v]) => {
    const x = (u - 0.5) * fw
    const y = (v - 0.5) * fh
    return [(x * c - y * s) / w + 0.5, (x * s + y * c) / h + 0.5]
  })
}

/**
 * Pixel bounds of the crop after Photoshop rotates the canvas by `angle` (the canvas grows to
 * fit; the photo stays centred).
 */
export function cropPixels(w: number, h: number, g: Geometry): { left: number; top: number; right: number; bottom: number } {
  const t = (Math.abs(g.angle) * Math.PI) / 180
  const W = w * Math.cos(t) + h * Math.sin(t)
  const H = w * Math.sin(t) + h * Math.cos(t)
  const k = inscribedScale(w, h, g.angle)
  const fw = w * k
  const fh = h * k
  const x0 = (W - fw) / 2
  const y0 = (H - fh) / 2
  return {
    left: Math.round(x0 + g.crop.left * fw),
    top: Math.round(y0 + g.crop.top * fh),
    right: Math.round(x0 + g.crop.right * fw),
    bottom: Math.round(y0 + g.crop.bottom * fh)
  }
}

/** Camera Raw settings for the lens fixes. Distortion correction moves pixels, so it is off when masks must line up. */
export function lensSettings(lens: LensFixes | undefined, keepGeometry: boolean): Record<string, string> {
  if (!lens) return {}
  const out: Record<string, string> = {}
  // Written explicitly when off too, so a setting synced to Lightroom earlier is turned off again.
  if (lens.profile) {
    out.LensProfileEnable = '1'
    out.LensProfileSetup = 'Auto'
    out.LensProfileVignettingScale = '100'
    out.LensProfileDistortionScale = keepGeometry ? '0' : '100'
  } else {
    out.LensProfileEnable = '0'
  }
  out.AutoLateralCA = lens.chromatic ? '1' : '0'
  return out
}
