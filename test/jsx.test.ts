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

describe('editor preview render (true colour / Camera Raw base)', () => {
  /** Run the script against a tiny fake Photoshop and record what it did. */
  function runFake(job: Parameters<typeof buildJsx>[0]) {
    const calls: string[] = []
    const written: Record<string, string> = {}
    const px = (n: number) => ({ as: () => n })
    const makeDoc = (name: string) => {
      const doc: Record<string, unknown> = {
        name,
        width: px(6000),
        height: px(4000),
        resolution: 300,
        bitsPerChannel: 'B8',
        activeLayer: { isBackgroundLayer: true, name: '', duplicate: () => ({ name: '' }) },
        flatten: () => calls.push('flatten'),
        convertProfile: (p: string) => calls.push('convertProfile ' + p),
        resizeImage: (w: { v: number }, h: { v: number }) => {
          calls.push(`resize ${w.v}x${h.v}`)
          doc.width = px(w.v)
          doc.height = px(h.v)
        },
        crop: () => calls.push('crop'),
        rotateCanvas: () => calls.push('rotate'),
        saveAs: (f: { fsName: string }) => calls.push('save ' + f.fsName),
        close: () => calls.push('close ' + name),
        duplicate: () => makeDoc('dup')
      }
      return doc
    }
    class FakeFile {
      fsName: string
      encoding = ''
      constructor(public path: string) {
        this.fsName = path
      }
      open() {}
      write(s: string) {
        written[this.path] = s
      }
      close() {}
    }
    const app = { displayDialogs: 0, preferences: { rulerUnits: 0 }, activeDocument: null, open: (f: FakeFile) => makeDoc(f.path) }
    const env = {
      app,
      File: FakeFile,
      CameraRAWOpenOptions: class {},
      CameraRAWSettingsType: { SELECTEDIMAGE: 1 },
      BitsPerChannelType: { EIGHT: 'B8', SIXTEEN: 'B16' },
      DialogModes: { NO: 0 },
      Units: { PIXELS: 0 },
      SaveOptions: { DONOTSAVECHANGES: 0 },
      Intent: { RELATIVECOLORIMETRIC: 0 },
      ResampleMethod: { BICUBIC: 0 },
      UnitValue: (v: number) => ({ v }),
      JPEGSaveOptions: class {},
      PhotoshopSaveOptions: class {},
      TiffSaveOptions: class {},
      FormatOptions: { STANDARDBASELINE: 0 },
      Extension: { LOWERCASE: 0 },
      ElementPlacement: { PLACEATBEGINNING: 0 },
      TIFFEncoding: { TIFFZIP: 0 }
    }
    const body = buildJsx(job).replace(/^#target photoshop\n/, '')
    new Function(...Object.keys(env), body)(...Object.values(env))
    return { calls, result: JSON.parse(written[job.resultFile]) as { ok: boolean; files: string[]; error: string } }
  }

  it('renders the whole frame in sRGB at exactly the editor size, without cropping', () => {
    const { calls, result } = runFake({
      base: 'C:\\t\\base\\IMG.CR3',
      layers: [],
      outBase: '',
      formats: [],
      resultFile: 'C:\\t\\result.json',
      crop: { top: 0.1, left: 0.1, bottom: 0.9, right: 0.9 },
      preview: { width: 2048, height: 1365, out: 'C:\\cache\\true-abc.jpg' }
    })
    expect(result.error).toBe('')
    expect(result.ok).toBe(true)
    expect(result.files).toEqual(['C:\\cache\\true-abc.jpg'])
    expect(calls).toContain('convertProfile sRGB IEC61966-2.1')
    expect(calls).toContain('resize 2048x1365')
    expect(calls).not.toContain('crop')
    expect(calls.filter((c) => c.startsWith('save '))).toEqual(['save C:\\cache\\true-abc.jpg'])
  })

  it('still exports normally without a preview target', () => {
    const { calls, result } = runFake({
      base: 'b',
      layers: [],
      outBase: 'D:\\edited\\IMG',
      formats: ['jpeg'],
      resultFile: 'r.json',
      crop: { top: 0.1, left: 0.1, bottom: 0.9, right: 0.9 }
    })
    expect(result.ok).toBe(true)
    expect(calls).toContain('crop')
    expect(calls).not.toContain('convertProfile sRGB IEC61966-2.1')
    expect(result.files).toEqual(['D:\\edited\\IMG.jpg'])
  })
})
