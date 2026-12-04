/**
 * Runs `fn(key)` once `delayMs` has passed with no new `schedule(key)` for that key.
 * Each key (a photo) waits on its own, so a burst of changes to one photo becomes one call.
 */
export function keyedDebounce(delayMs: number, fn: (key: string) => void) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  return {
    schedule(key: string): void {
      clearTimeout(timers.get(key))
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          fn(key)
        }, delayMs)
      )
    },
    cancel(key: string): void {
      clearTimeout(timers.get(key))
      timers.delete(key)
    },
    pending: (key: string): boolean => timers.has(key)
  }
}

/**
 * How long edits must stay still before the full-quality PSD and JPEG are rendered by itself.
 * Long enough that a slider drag or a run of quick changes becomes one Photoshop render, and
 * that the faster true-colour preview (about a second after a pause) goes first.
 */
export const AUTO_EXPORT_SETTLE_MS = 6000
