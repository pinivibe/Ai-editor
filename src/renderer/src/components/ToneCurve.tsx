import { curveOffset } from '@shared/preview'
import type { Adjustments } from '@shared/types'

/** The tone curve the region sliders make, drawn like Lightroom's parametric curve. */
export function ToneCurve({ values }: { values: Partial<Adjustments> }) {
  const S = 200
  const pts: string[] = []
  for (let i = 0; i <= 64; i++) {
    const x = i / 64
    const y = Math.min(1, Math.max(0, x + curveOffset(x, values.curveShadows ?? 0, values.curveDarks ?? 0, values.curveLights ?? 0, values.curveHighlights ?? 0)))
    pts.push(`${(x * S).toFixed(1)},${((1 - y) * S).toFixed(1)}`)
  }
  return (
    <svg className="tone-curve" viewBox={`0 0 ${S} ${S}`} aria-label="Tone curve">
      {[0.25, 0.5, 0.75].map((f) => (
        <g key={f}>
          <line x1={f * S} y1={0} x2={f * S} y2={S} className="grid" />
          <line x1={0} y1={f * S} x2={S} y2={f * S} className="grid" />
        </g>
      ))}
      <line x1={0} y1={S} x2={S} y2={0} className="diag" />
      <polyline points={pts.join(' ')} className="curve" />
    </svg>
  )
}
