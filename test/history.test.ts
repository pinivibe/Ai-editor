import { describe, expect, it } from 'vitest'
import { emptyHistory, record, redo, undo } from '../src/shared/history'
import type { PhotoEdits } from '../src/shared/types'

const ed = (exposure: number, points: PhotoEdits['points'] = []): PhotoEdits =>
  ({ global: { exposure }, points, updatedAt: '' }) as unknown as PhotoEdits

describe('edit history', () => {
  it('undoes and redoes, coalescing a slider drag into one step', () => {
    let h = emptyHistory()
    h = record(h, ed(0), 1000)
    h = record(h, ed(0.1), 1100)
    h = record(h, ed(0.2), 1200)
    h = record(h, ed(0.3), 5000)
    expect(h.past.map((e) => e.global.exposure)).toEqual([0, 0.3])
    const u = undo(h, ed(0.5))!
    expect(u.edits.global.exposure).toBe(0.3)
    const u2 = undo(u.h, u.edits)!
    expect(u2.edits.global.exposure).toBe(0)
    const r = redo(u2.h, u2.edits)!
    expect(r.edits.global.exposure).toBe(0.3)
    expect(redo(r.h, r.edits)!.edits.global.exposure).toBe(0.5)
  })

  it('folds AI results into the step that started them and a new change clears redo', () => {
    let h = emptyHistory()
    h = record(h, ed(0), 1000) // comment added
    const thinking = ed(0, [{ id: 'a', status: 'thinking' } as never])
    const h2 = record(h, thinking, 9000) // AI answer arrives
    expect(h2).toBe(h)
    const u = undo(h, ed(1))!
    expect(u.h.future.length).toBe(1)
    expect(record(u.h, u.edits, 20000).future.length).toBe(0)
  })
})
