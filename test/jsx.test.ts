import { describe, expect, it } from 'vitest'
import { buildJsx } from '../src/main/photoshop'

describe('Photoshop script', () => {
  it('is valid script with Windows paths embedded safely', () => {
    const jsx = buildJsx({
      base: 'C:\\Users\\Pini\\AppData\\Local\\Temp\\job\\base\\IMG_0001.CR3',
      layers: [{ file: 'C:\\t\\pin0\\IMG_0001.CR3', mask: 'C:\\t\\pin0-mask.png', name: '1. sky "too" bright' }],
      outBase: 'D:\\Shoots\\edited\\IMG_0001',
      formats: ['psd', 'jpeg'],
      resultFile: 'C:\\t\\result.json'
    })
    const body = jsx.replace(/^#target photoshop\n/, '')
    expect(() => new Function(body)).not.toThrow()
    expect(jsx).toContain('CameraRAWSettingsType.SELECTEDIMAGE')
    expect(jsx).toContain("charIDToTypeID('RvlS')")
  })
  it('writes valid JSON results even with quotes and backslashes', () => {
    const jsx = buildJsx({ base: 'b', layers: [], outBase: 'o', formats: [], resultFile: 'r' })
    // Pull out the escaping helper and run it the way ExtendScript would.
    const m = /var esc = (function[^;]+;\s*\});/.exec(jsx)
    expect(m).toBeTruthy()
    const esc = new Function('return ' + m![1])() as (s: string) => string
    const s = 'C:\\x\\"y"\nz'
    expect(JSON.parse('"' + esc(s) + '"')).toBe('C:\\x\\"y" z')
  })
})

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { outputName } from '../src/main/photoshop'

describe('output names', () => {
  it('keeps RAW+JPEG pairs from overwriting each other', async () => {
    const d = mkdtempSync(join(tmpdir(), 'names-'))
    for (const f of ['IMG_1.CR3', 'IMG_1.JPG', 'IMG_2.NEF']) writeFileSync(join(d, f), '')
    expect(await outputName(join(d, 'IMG_1.CR3'))).toBe('IMG_1_CR3')
    expect(await outputName(join(d, 'IMG_1.JPG'))).toBe('IMG_1_JPG')
    expect(await outputName(join(d, 'IMG_2.NEF'))).toBe('IMG_2')
  })
})
