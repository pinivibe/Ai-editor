import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeAtomic } from '../src/main/library'

describe('writeAtomic', () => {
  it('serializes concurrent writes to the same file and keeps the last one', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aiedit-'))
    const file = path.join(dir, 'sub', 'state.json')
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(file, `v${i}`)))
    expect(await fs.readFile(file, 'utf8')).toBe('v19')
    expect((await fs.readdir(path.dirname(file))).filter((f) => f.includes('.tmp-'))).toEqual([])
    await fs.rm(dir, { recursive: true, force: true })
  })
})
