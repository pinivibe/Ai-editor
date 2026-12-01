import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, type WheelEvent } from 'react'

export interface ZoomState {
  /** Screen pixels per photo pixel (1 = 100%), or null to fit the photo in the view. */
  zoom: number | null
  /** Centre of the view in 0-1 photo coordinates. */
  cx: number
  cy: number
}

interface Props {
  /** Full-resolution size of the photo. */
  fullW: number
  fullH: number
  view: ZoomState
  onView: (v: ZoomState) => void
  /** Draw the region (0-1 coordinates) at the given size. Null while the photo isn't ready. */
  render: (u0: number, v0: number, u1: number, v1: number, w: number, h: number) => Promise<ImageData | null>
  /** Changes whenever the photo's edits change, so the view redraws. */
  renderKey: string
  label?: ReactNode
  active?: boolean
  onActivate?: () => void
}

const ZOOMS = [0.25, 0.5, 1, 2, 4]

/** A photo you can zoom (to 100% and beyond) and pan by dragging. */
export function DetailView({ fullW, fullH, view, onView, render, renderKey, label, active, onActivate }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [drag, setDrag] = useState<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [drawing, setDrawing] = useState(false)

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fit = size.w && fullW ? Math.min(size.w / fullW, size.h / fullH) : 1
  const z = view.zoom ?? fit
  // Visible region in photo coordinates.
  const rw = size.w / (z * fullW)
  const rh = size.h / (z * fullH)
  const cx = view.zoom ? view.cx : 0.5
  const cy = view.zoom ? view.cy : 0.5

  useEffect(() => {
    if (!size.w || !size.h || !fullW) return
    let cancelled = false
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    // Never draw more pixels than the photo has in view (no point at 400%), never fewer than the screen needs.
    const outW = Math.max(1, Math.round(Math.min(size.w * dpr, rw * fullW * Math.max(1, dpr))))
    const outH = Math.max(1, Math.round((outW * size.h) / size.w))
    setDrawing(true)
    const t = setTimeout(async () => {
      const img = await render(cx - rw / 2, cy - rh / 2, cx + rw / 2, cy + rh / 2, outW, outH).catch(() => null)
      if (cancelled || !img || !canvas.current) return
      canvas.current.width = img.width
      canvas.current.height = img.height
      canvas.current.getContext('2d')!.putImageData(img, 0, 0)
      setOffset({ x: 0, y: 0 })
      setDrawing(false)
    }, 16)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h, fullW, fullH, z, cx, cy, renderKey])

  const clampC = (v: number, span: number) => (span >= 1 ? 0.5 : Math.min(1 - span / 2, Math.max(span / 2, v)))

  const onDown = (e: RPointerEvent) => {
    onActivate?.()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setDrag({ x: e.clientX, y: e.clientY, cx, cy, moved: false })
  }
  const onMove = (e: RPointerEvent) => {
    if (!drag) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    if (!view.zoom) return
    setOffset({ x: dx, y: dy })
    setDrag({ ...drag, moved: true })
  }
  const onUp = (e: RPointerEvent) => {
    if (!drag) return
    const r = wrap.current!.getBoundingClientRect()
    if (drag.moved && view.zoom) {
      const dx = (e.clientX - drag.x) / (z * fullW)
      const dy = (e.clientY - drag.y) / (z * fullH)
      onView({ zoom: view.zoom, cx: clampC(drag.cx - dx, rw), cy: clampC(drag.cy - dy, rh) })
    } else {
      // A click zooms to 100% on that spot, or back out to fit.
      const px = cx - rw / 2 + ((e.clientX - r.left) / r.width) * rw
      const py = cy - rh / 2 + ((e.clientY - r.top) / r.height) * rh
      if (view.zoom) onView({ zoom: null, cx: 0.5, cy: 0.5 })
      else {
        const span = size.w / fullW
        const spanY = size.h / fullH
        onView({ zoom: 1, cx: clampC(px, span), cy: clampC(py, spanY) })
      }
    }
    setDrag(null)
  }
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey && !view.zoom) return
    const r = wrap.current!.getBoundingClientRect()
    if (!e.ctrlKey && !e.metaKey) {
      // Plain wheel pans when zoomed in.
      onView({ zoom: view.zoom, cx: clampC(cx + e.deltaX / (z * fullW), rw), cy: clampC(cy + e.deltaY / (z * fullH), rh) })
      return
    }
    const px = cx - rw / 2 + ((e.clientX - r.left) / r.width) * rw
    const py = cy - rh / 2 + ((e.clientY - r.top) / r.height) * rh
    const next = e.deltaY < 0 ? ZOOMS.find((q) => q > z * 1.01) : [...ZOOMS].reverse().find((q) => q < z * 0.99)
    if (!next || next <= fit) {
      onView({ zoom: null, cx: 0.5, cy: 0.5 })
      return
    }
    const nrw = size.w / (next * fullW)
    const nrh = size.h / (next * fullH)
    // Keep the point under the mouse where it is.
    const fx = (e.clientX - r.left) / r.width
    const fy = (e.clientY - r.top) / r.height
    onView({ zoom: next, cx: clampC(px - (fx - 0.5) * nrw, nrw), cy: clampC(py - (fy - 0.5) * nrh, nrh) })
  }

  return (
    <div
      ref={wrap}
      className={['detail-view', view.zoom ? 'zoomed' : '', active ? 'active' : '', drag?.moved ? 'dragging' : ''].join(' ')}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onWheel={onWheel}
    >
      <canvas ref={canvas} className="detail-canvas" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }} />
      {label && <div className="detail-label">{label}</div>}
      <div className="detail-zoom">
        {drawing && <span className="spinner" />}
        {Math.round(z * 100)}%
      </div>
    </div>
  )
}
