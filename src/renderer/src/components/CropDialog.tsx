import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { FULL_CROP, inscribedScale, type CropRect, type Geometry } from '@shared/geometry'

interface Props {
  /** The photo to show (data URL or file URL) and its size. */
  url: string
  width: number
  height: number
  initial?: Geometry
  onApply: (g: Geometry | undefined) => void
  onClose: () => void
}

const ASPECTS: Array<{ id: string; label: string; ratio?: number | 'original' }> = [
  { id: 'free', label: 'Free' },
  { id: 'original', label: 'Original', ratio: 'original' },
  { id: '1:1', label: 'Square', ratio: 1 },
  { id: '4:5', label: '4 : 5 (portrait)', ratio: 4 / 5 },
  { id: '5:4', label: '5 : 4', ratio: 5 / 4 },
  { id: '2:3', label: '2 : 3 (portrait)', ratio: 2 / 3 },
  { id: '3:2', label: '3 : 2', ratio: 3 / 2 },
  { id: '16:9', label: '16 : 9', ratio: 16 / 9 }
]

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Largest centred rect of the given (pixel) ratio inside the current rect, as a fraction of the frame. */
function fitRatio(c: CropRect, ratio: number, fw: number, fh: number): CropRect {
  const cw = (c.right - c.left) * fw
  const ch = (c.bottom - c.top) * fh
  let w = cw
  let h = cw / ratio
  if (h > ch) {
    h = ch
    w = ch * ratio
  }
  const cx = ((c.left + c.right) / 2) * fw
  const cy = ((c.top + c.bottom) / 2) * fh
  return { left: (cx - w / 2) / fw, right: (cx + w / 2) / fw, top: (cy - h / 2) / fh, bottom: (cy + h / 2) / fh }
}

export function CropDialog({ url, width, height, initial, onApply, onClose }: Props) {
  const [angle, setAngle] = useState(initial?.angle ?? 0)
  const [crop, setCrop] = useState<CropRect>(initial?.crop ?? FULL_CROP)
  const [aspectId, setAspectId] = useState(() => {
    if (!initial?.aspect) return 'free'
    return ASPECTS.find((a) => typeof a.ratio === 'number' && Math.abs(a.ratio - initial.aspect!) < 0.001)?.id ?? 'free'
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 640, h: 427 })
  const k = inscribedScale(width, height, angle)
  // The frame (after straightening) keeps the photo's proportions.
  useEffect(() => {
    const maxW = Math.min(820, window.innerWidth - 120)
    const maxH = Math.min(560, window.innerHeight - 280)
    const s = Math.min(maxW / width, maxH / height)
    setBox({ w: Math.round(width * s), h: Math.round(height * s) })
  }, [width, height])

  const ratioFor = (id: string): number | undefined => {
    const a = ASPECTS.find((x) => x.id === id)?.ratio
    return a === 'original' ? width / height : a
  }
  const setAspect = (id: string) => {
    setAspectId(id)
    const r = ratioFor(id)
    if (r) setCrop((c) => fitRatio(c, r, box.w, box.h))
  }

  const drag = useRef<{ handle: Handle; x: number; y: number; start: CropRect } | null>(null)
  const onDown = (handle: Handle) => (e: ReactPointerEvent) => {
    e.stopPropagation()
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { handle, x: e.clientX, y: e.clientY, start: crop }
  }
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = (e.clientX - d.x) / box.w
    const dy = (e.clientY - d.y) / box.h
    const s = d.start
    const min = 0.05
    let c: CropRect
    if (d.handle === 'move') {
      const w = s.right - s.left
      const h = s.bottom - s.top
      const l = clamp(s.left + dx, 0, 1 - w)
      const t = clamp(s.top + dy, 0, 1 - h)
      c = { left: l, top: t, right: l + w, bottom: t + h }
    } else {
      c = { ...s }
      if (d.handle.includes('w')) c.left = clamp(s.left + dx, 0, s.right - min)
      if (d.handle.includes('e')) c.right = clamp(s.right + dx, s.left + min, 1)
      if (d.handle.includes('n')) c.top = clamp(s.top + dy, 0, s.bottom - min)
      if (d.handle.includes('s')) c.bottom = clamp(s.bottom + dy, s.top + min, 1)
      const r = ratioFor(aspectId)
      if (r && (d.handle === 'n' || d.handle === 's')) {
        // Top or bottom edge: the height follows the drag and the width follows the height (centred).
        const pxH = (c.bottom - c.top) * box.h
        let newW = (pxH * r) / box.w
        const cx = (s.left + s.right) / 2
        newW = Math.min(newW, 2 * Math.min(cx, 1 - cx))
        const newH = (newW * box.w) / r / box.h
        c.left = cx - newW / 2
        c.right = cx + newW / 2
        if (d.handle === 'n') c.top = c.bottom - newH
        else c.bottom = c.top + newH
      } else if (r) {
        // Keep the ratio: width follows the dragged edge, height follows width (anchored on the fixed side).
        const pxW = (c.right - c.left) * box.w
        let pxH = pxW / r
        const maxH = (d.handle.includes('n') ? s.bottom : 1 - c.top) * box.h
        if (pxH > maxH) pxH = maxH
        const newW = (pxH * r) / box.w
        if (d.handle.includes('w')) c.left = c.right - newW
        else c.right = c.left + newW
        if (d.handle.includes('n')) c.top = c.bottom - pxH / box.h
        else c.bottom = c.top + pxH / box.h
      }
    }
    setCrop(c)
  }
  const onUp = () => {
    drag.current = null
  }

  // The photo is rotated and scaled up so the straightened frame has no empty corners.
  const imgStyle = {
    width: box.w,
    height: box.h,
    transform: `rotate(${angle}deg) scale(${1 / k})`
  }
  const rectStyle = { left: `${crop.left * 100}%`, top: `${crop.top * 100}%`, width: `${(crop.right - crop.left) * 100}%`, height: `${(crop.bottom - crop.top) * 100}%` }
  const isFull = Math.abs(angle) < 0.01 && crop.left <= 0.0005 && crop.top <= 0.0005 && crop.right >= 0.9995 && crop.bottom >= 0.9995

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal crop-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Crop &amp; straighten</h2>
        <div className="crop-stage" ref={boxRef} style={{ width: box.w, height: box.h }} onPointerMove={onMove} onPointerUp={onUp}>
          <div className="crop-clip">
            <img src={url} alt="" draggable={false} style={imgStyle} className="crop-img" />
            <div className="crop-rect" style={rectStyle}>
              <div className="crop-grid" />
            </div>
          </div>
          <div className="crop-hit" style={rectStyle} onPointerDown={onDown('move')}>
            {(['nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'] as Handle[]).map((h) => (
              <div key={h} className={`crop-handle ${h}`} onPointerDown={onDown(h)} />
            ))}
          </div>
        </div>
        <div className="crop-controls">
          <label className="slider-row">
            <span className="slider-label">Straighten</span>
            <input type="range" min={-45} max={45} step={0.1} value={angle} onChange={(e) => setAngle(Number(e.target.value))} onDoubleClick={() => setAngle(0)} />
            <span className="slider-value">{angle > 0 ? '+' : ''}{angle.toFixed(1)}°</span>
          </label>
          <label className="field inline">
            Aspect
            <select value={aspectId} onChange={(e) => setAspect(e.target.value)}>
              {ASPECTS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small-note">
          Drag the corners or edges, or drag inside the frame to move it. Double-click the slider to level it again. Your point edits and AI edits stay where they are; the crop is applied when the photo is exported.
        </p>
        <div className="modal-actions">
          <button
            className="ghost"
            onClick={() => {
              setAngle(0)
              setCrop(FULL_CROP)
              setAspectId('free')
            }}
          >
            Reset
          </button>
          <span className="spacer" />
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary"
            onClick={() => {
              onApply(isFull ? undefined : { angle: Math.round(angle * 10) / 10, crop, aspect: ratioFor(aspectId) })
              onClose()
            }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
