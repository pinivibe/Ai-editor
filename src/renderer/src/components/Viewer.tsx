import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PointEdit } from '@shared/types'

interface Props {
  width: number
  height: number
  rendered: ImageData | null
  original: HTMLCanvasElement | null
  showOriginal: boolean
  pins: PointEdit[]
  selectedId: string | null
  draft: { x: number; y: number; masking: boolean } | null
  overlayMask: Float32Array | null
  /** Generated layers (full-frame transparent images), drawn over the photo in pin order. */
  genUrls: string[]
  /** Crop outline (four corners in 0-1 photo coordinates); outside it is dimmed. */
  crop?: Array<[number, number]> | null
  onClickImage: (x: number, y: number) => void
  onSelectPin: (id: string) => void
  onSubmitDraft: (text: string) => void
  onCancelDraft: () => void
  /** Pinch (or Ctrl+wheel) to zoom in at a spot, given as a fraction (0-1) of the viewer's size. */
  onZoomGesture?: (fx: number, fy: number, deltaY: number) => void
}

export function Viewer(props: Props) {
  const { width, height, rendered, original, showOriginal, pins, selectedId, draft, overlayMask } = props
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [text, setText] = useState('')

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const pad = 32
      const cw = el.clientWidth - pad
      const ch = el.clientHeight - pad
      const s = Math.min(cw / width, ch / height)
      setBox({ w: Math.max(1, Math.floor(width * s)), h: Math.max(1, Math.floor(height * s)) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [width, height])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    if (showOriginal && original) ctx.drawImage(original, 0, 0)
    else if (rendered && rendered.width === width && rendered.height === height) ctx.putImageData(rendered, 0, 0)
    else if (rendered) {
      // Low-res drag proxy: stretch it over the full-size canvas.
      const tmp = document.createElement('canvas')
      tmp.width = rendered.width
      tmp.height = rendered.height
      tmp.getContext('2d')!.putImageData(rendered, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(tmp, 0, 0, width, height)
    }
    else if (original) ctx.drawImage(original, 0, 0)
  }, [rendered, original, showOriginal, width, height])

  useEffect(() => {
    const c = overlayRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    if (!overlayMask || overlayMask.length !== width * height) return
    const id = ctx.createImageData(width, height)
    for (let i = 0; i < overlayMask.length; i++) {
      const a = overlayMask[i]
      id.data[i * 4] = 255
      id.data[i * 4 + 1] = 70
      id.data[i * 4 + 2] = 90
      id.data[i * 4 + 3] = Math.round(a * 110)
    }
    ctx.putImageData(id, 0, 0)
  }, [overlayMask, width, height])

  // A native listener, so a laptop touchpad pinch zooms the photo instead of the window.
  const zoomGesture = useRef(props.onZoomGesture)
  zoomGesture.current = props.onZoomGesture
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !zoomGesture.current) return
      e.preventDefault()
      if (e.deltaY >= 0) return
      const r = el.getBoundingClientRect()
      zoomGesture.current((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    setText('')
  }, [draft?.x, draft?.y])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    if (x < 0 || y < 0 || x > 1 || y > 1) return
    props.onClickImage(x, y)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (text.trim()) props.onSubmitDraft(text.trim())
    } else if (e.key === 'Escape') props.onCancelDraft()
  }

  return (
    <div className="viewer" ref={wrapRef}>
      <div className="stage" style={{ width: box.w, height: box.h }} onClick={handleClick}>
        <canvas ref={canvasRef} width={width} height={height} className="photo-canvas" />
        {!showOriginal && props.genUrls.map((u) => <img key={u} src={u} className="gen-layer" alt="" draggable={false} />)}
        <canvas ref={overlayRef} width={width} height={height} className="overlay-canvas" />
        {props.crop && !showOriginal && (
          <svg className="crop-shade" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
            <path
              fillRule="evenodd"
              d={`M0 0H1V1H0Z M${props.crop.map(([x, y]) => `${x} ${y}`).join(' L')} Z`}
              fill="rgba(0,0,0,0.62)"
            />
            <polygon points={props.crop.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {pins.map((p, i) => (
          <button
            key={p.id}
            className={[
              'pin',
              p.id === selectedId ? 'selected' : '',
              p.status === 'thinking' ? 'thinking' : '',
              p.status === 'error' ? 'error' : '',
              p.enabled ? '' : 'disabled'
            ].join(' ')}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
            onClick={(e) => {
              e.stopPropagation()
              props.onSelectPin(p.id)
            }}
            title={p.thread[0]?.text}
          >
            {i + 1}
          </button>
        ))}
        {draft && (
          <>
            <div className="pin draft" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
              +
            </div>
            <div
              className={`draft-box ${draft.x > 0.6 ? 'left' : ''} ${draft.y > 0.7 ? 'up' : ''}`}
              style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}
              onClick={(e) => e.stopPropagation()}
            >
              <textarea
                autoFocus
                placeholder="What should change here? e.g. “sky is too bright, bring back the clouds”"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKey}
                rows={3}
              />
              <div className="draft-actions">
                <span className="hint">{draft.masking ? 'Selecting…' : 'Enter to apply'}</span>
                <button className="ghost" onClick={props.onCancelDraft}>
                  Cancel
                </button>
                <button className="primary" disabled={!text.trim()} onClick={() => props.onSubmitDraft(text.trim())}>
                  Apply
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
