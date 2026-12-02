// AI work runs in the background, per photo, so the photographer can move between photos while
// Claude or the image AI is busy. These helpers track what is running on which photo (for the
// filmstrip badges) and keep only a few image AI requests in flight at once (a queue).

export type AiJobKind = 'comment' | 'paint' | 'auto' | 'look'

/** Running AI jobs, by photo path. A photo with no entry has nothing running. */
export type AiBusy = Record<string, AiJobKind[]>

export function addJob(busy: AiBusy, path: string, kind: AiJobKind): AiBusy {
  return { ...busy, [path]: [...(busy[path] ?? []), kind] }
}

export function removeJob(busy: AiBusy, path: string, kind: AiJobKind): AiBusy {
  const list = busy[path]
  if (!list) return busy
  const i = list.indexOf(kind)
  if (i < 0) return busy
  const rest = [...list.slice(0, i), ...list.slice(i + 1)]
  const next = { ...busy }
  if (rest.length) next[path] = rest
  else delete next[path]
  return next
}

const KIND_LABEL: Record<AiJobKind, string> = {
  comment: 'Claude is working on a comment',
  paint: 'The image AI is painting',
  auto: 'Colour correcting',
  look: 'Finding a look'
}

/** Tooltip for a photo's busy badge, e.g. "2 AI edits running: Claude is working on a comment, …". */
export function busyTitle(kinds: AiJobKind[]): string {
  const parts = [...new Set(kinds)].map((k) => KIND_LABEL[k])
  return `${kinds.length === 1 ? '1 AI edit' : `${kinds.length} AI edits`} running: ${parts.join(', ')}. You can keep working on other photos.`
}

/**
 * Runs at most `max` tasks at once; the rest wait their turn in order.
 * `onWait` is told whenever a task has to wait (true) and when it starts (false).
 */
export function createLimiter(max: number) {
  let running = 0
  const waiting: Array<() => void> = []
  // A finished task hands its slot straight to the next one in line, so a newcomer can't jump the queue.
  const next = () => {
    const wake = waiting.shift()
    if (wake) wake()
    else running--
  }
  return async function limit<T>(task: () => Promise<T>, onWait?: (waiting: boolean) => void): Promise<T> {
    if (running >= max) {
      onWait?.(true)
      await new Promise<void>((resolve) => waiting.push(resolve))
      onWait?.(false)
    } else running++
    try {
      return await task()
    } finally {
      next()
    }
  }
}

/** Short quote of the photographer's comment, for the "finished" notice. */
export function quoteComment(text: string | undefined, max = 40): string {
  const t = (text ?? '').trim().replace(/\s+/g, ' ')
  if (!t) return ''
  return `“${t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t}”`
}
