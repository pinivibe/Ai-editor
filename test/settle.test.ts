import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keyedDebounce } from '../src/shared/settle'

describe('keyedDebounce', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs once after a burst of changes settles', () => {
    const fn = vi.fn()
    const d = keyedDebounce(6000, fn)
    for (let i = 0; i < 20; i++) {
      d.schedule('a.jpg')
      vi.advanceTimersByTime(500)
    }
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(6000)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledWith('a.jpg')
    expect(d.pending('a.jpg')).toBe(false)
  })

  it('keeps each photo on its own timer', () => {
    const fn = vi.fn()
    const d = keyedDebounce(1000, fn)
    d.schedule('a')
    vi.advanceTimersByTime(600)
    d.schedule('b')
    vi.advanceTimersByTime(400)
    expect(fn.mock.calls).toEqual([['a']])
    vi.advanceTimersByTime(600)
    expect(fn.mock.calls).toEqual([['a'], ['b']])
  })

  it('cancel stops a pending run', () => {
    const fn = vi.fn()
    const d = keyedDebounce(1000, fn)
    d.schedule('a')
    d.cancel('a')
    vi.advanceTimersByTime(5000)
    expect(fn).not.toHaveBeenCalled()
  })
})
