import { describe, expect, it } from 'vitest'
import { addJob, busyTitle, createLimiter, quoteComment, removeJob, type AiBusy } from '../src/renderer/src/aiJobs'

describe('per-photo AI jobs', () => {
  it('tracks jobs by photo and clears a photo when its last job ends', () => {
    let b: AiBusy = {}
    b = addJob(b, 'a.jpg', 'comment')
    b = addJob(b, 'a.jpg', 'comment')
    b = addJob(b, 'b.jpg', 'auto')
    expect(b).toEqual({ 'a.jpg': ['comment', 'comment'], 'b.jpg': ['auto'] })
    b = removeJob(b, 'a.jpg', 'comment')
    expect(b['a.jpg']).toEqual(['comment'])
    b = removeJob(b, 'a.jpg', 'comment')
    expect('a.jpg' in b).toBe(false)
    expect(removeJob(b, 'zzz.jpg', 'paint')).toBe(b)
  })

  it('describes what is running', () => {
    expect(busyTitle(['comment'])).toMatch(/^1 AI edit running: Claude/)
    expect(busyTitle(['comment', 'comment', 'auto'])).toMatch(/^3 AI edits running: Claude is working on a comment, Colour correcting\./)
  })

  it('quotes comments briefly', () => {
    expect(quoteComment('  add   sunglasses ')).toBe('“add sunglasses”')
    expect(quoteComment('x'.repeat(60), 10)).toBe('“xxxxxxxxx…”')
    expect(quoteComment(undefined)).toBe('')
  })
})

describe('createLimiter', () => {
  it('runs at most N at once, in order, and never lets a newcomer jump the queue', async () => {
    const limit = createLimiter(2)
    let running = 0
    let peak = 0
    const order: number[] = []
    const releases: Array<() => void> = []
    const task = (n: number) => () =>
      new Promise<number>((resolve) => {
        running++
        peak = Math.max(peak, running)
        order.push(n)
        releases.push(() => {
          running--
          resolve(n)
        })
      })
    const waits: number[] = []
    const ps = [1, 2, 3, 4].map((n) => limit(task(n), (w) => w && waits.push(n)))
    await Promise.resolve()
    expect(order).toEqual([1, 2])
    expect(waits).toEqual([3, 4])
    releases[0]()
    // A newcomer arriving right as a slot frees up waits behind 3 and 4.
    ps.push(limit(task(5)))
    await new Promise((r) => setTimeout(r, 0))
    expect(order).toEqual([1, 2, 3])
    expect(peak).toBe(2)
    releases[1]()
    await new Promise((r) => setTimeout(r, 0))
    releases[2]()
    await new Promise((r) => setTimeout(r, 0))
    expect(order).toEqual([1, 2, 3, 4, 5])
    releases[3]()
    releases[4]()
    expect(await Promise.all(ps)).toEqual([1, 2, 3, 4, 5])
    expect(peak).toBe(2)
  })

  it('frees the slot when a task fails', async () => {
    const limit = createLimiter(1)
    await expect(limit(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(await limit(async () => 7)).toBe(7)
  })
})
