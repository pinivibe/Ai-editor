// Undo / redo for a photo's edits. Every user change records the state before it; a burst of
// changes (dragging a slider) counts as one step. Results that arrive from the AIs while a pin
// is still working are folded into the step that started them, so undo goes back to before the
// comment, not to a half-finished state.

import type { PhotoEdits } from './types'

export interface EditHistory {
  past: PhotoEdits[]
  future: PhotoEdits[]
  lastAt: number
}

export const HISTORY_LIMIT = 100
export const COALESCE_MS = 600

export const emptyHistory = (): EditHistory => ({ past: [], future: [], lastAt: 0 })

/** True when no comment or AI edit is still running. */
export function settled(e: PhotoEdits): boolean {
  return e.points.every((p) => p.status !== 'thinking' && p.gen?.status !== 'working')
}

/** Record `prev` (the state before a change made at time `at`). */
export function record(h: EditHistory, prev: PhotoEdits, at: number): EditHistory {
  // AI results landing on a working pin belong to the step that started it.
  if (!settled(prev)) return h
  if (at - h.lastAt < COALESCE_MS && h.past.length) return { ...h, future: [], lastAt: at }
  return { past: [...h.past, prev].slice(-HISTORY_LIMIT), future: [], lastAt: at }
}

export function undo(h: EditHistory, current: PhotoEdits): { h: EditHistory; edits: PhotoEdits } | null {
  if (!h.past.length) return null
  const edits = h.past[h.past.length - 1]
  return { h: { past: h.past.slice(0, -1), future: [...h.future, current], lastAt: 0 }, edits }
}

export function redo(h: EditHistory, current: PhotoEdits): { h: EditHistory; edits: PhotoEdits } | null {
  if (!h.future.length) return null
  const edits = h.future[h.future.length - 1]
  return { h: { past: [...h.past, current], future: h.future.slice(0, -1), lastAt: 0 }, edits }
}

/**
 * A restored state can't wait for answers that were dropped when it was left: comments and AI
 * edits still marked as running become errors the photographer can retry.
 */
export function normalizeRestored(e: PhotoEdits): PhotoEdits {
  if (settled(e)) return e
  return {
    ...e,
    points: e.points.map((p) => ({
      ...p,
      ...(p.status === 'thinking' ? { status: 'error' as const, error: 'Interrupted by undo. Send the comment again.' } : {}),
      ...(p.gen?.status === 'working' ? { gen: { ...p.gen, status: 'error' as const, error: 'Interrupted by undo. Make another version.' } } : {})
    }))
  }
}
