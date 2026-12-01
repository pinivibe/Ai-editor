// A photo in the library is identified by a "key". For a normal photo the key is its file
// path. A virtual copy (a second set of edits on the same file, like Lightroom's) uses
// "<path>|<n>": "|" can never appear in a Windows file name, so keys never clash with a file.

const SEP = '|'

export function realPath(key: string): string {
  const i = key.lastIndexOf(SEP)
  return i < 0 ? key : key.slice(0, i)
}

/** 0 for the master photo, 1, 2, ... for virtual copies. */
export function copyNumber(key: string): number {
  const i = key.lastIndexOf(SEP)
  if (i < 0) return 0
  const n = Number(key.slice(i + 1))
  return Number.isInteger(n) && n > 0 ? n : 0
}

export const copyKey = (path: string, n: number): string => (n > 0 ? `${realPath(path)}${SEP}${n}` : realPath(path))

/** A file-name-safe stem for state files: "IMG_1.CR2" or "IMG_1.CR2.copy2". */
export function stateStem(key: string): string {
  const base = realPath(key).split(/[\\/]/).pop() ?? ''
  const n = copyNumber(key)
  return n ? `${base}.copy${n}` : base
}
