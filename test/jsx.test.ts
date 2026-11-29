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

import { readCrop } from '../src/main/photoshop'

describe('Lightroom crop', () => {
  it('reads an unrotated crop and skips rotated ones', () => {
    const xml = 'crs:HasCrop="True" crs:CropTop="0.1" crs:CropLeft="0.2" crs:CropBottom="0.9" crs:CropRight="0.8" crs:CropAngle="0"'
    expect(readCrop(xml).crop).toEqual({ top: 0.1, left: 0.2, bottom: 0.9, right: 0.8 })
    expect(readCrop(xml.replace('CropAngle="0"', 'CropAngle="2.5"')).crop).toBeUndefined()
    expect(readCrop(xml.replace('CropAngle="0"', 'CropAngle="2.5"')).warning).toBeTruthy()
    expect(readCrop('crs:HasCrop="False"').crop).toBeUndefined()
  })
  it('crop code in the script is valid', () => {
    const jsx = buildJsx({ base: 'b', crop: { top: 0.1, left: 0.1, bottom: 0.9, right: 0.9 }, warnings: ['w'], layers: [], outBase: 'o', formats: ['jpeg'], resultFile: 'r' })
    expect(() => new Function(jsx.replace(/^#target photoshop\n/, ''))).not.toThrow()
    expect(jsx).toContain('base.crop(')
  })
})

describe('readCrop element-form XMP (embedded in DNG/JPEG)', () => {
  it('reads an embedded crop', () => {
    const xml = '<crs:HasCrop>True</crs:HasCrop><crs:CropTop>0.1</crs:CropTop><crs:CropLeft>0.2</crs:CropLeft><crs:CropBottom>0.9</crs:CropBottom><crs:CropRight>0.8</crs:CropRight><crs:CropAngle>0</crs:CropAngle>'
    expect(readCrop(xml).crop).toEqual({ top: 0.1, left: 0.2, bottom: 0.9, right: 0.8 })
  })
  it('ignores an empty packet', () => {
    expect(readCrop('')).toEqual({})
  })
})
