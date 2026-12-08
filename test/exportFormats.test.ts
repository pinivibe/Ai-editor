import { describe, expect, it } from 'vitest'
import { exportFormats, mergeFormats } from '../src/shared/exportFormats'

describe('exportFormats', () => {
  it('is JPEG only by default, even if an old setting listed the PSD', () => {
    expect(exportFormats(['jpeg'], false)).toEqual(['jpeg'])
    expect(exportFormats(['psd', 'jpeg'], false)).toEqual(['jpeg'])
    expect(exportFormats(['psd'], false)).toEqual(['jpeg'])
  })
  it('adds the PSD only when asked for', () => {
    expect(exportFormats(['jpeg'], true)).toEqual(['psd', 'jpeg'])
    expect(exportFormats(['tiff', 'jpeg'], true)).toEqual(['psd', 'tiff', 'jpeg'])
  })
})

describe('mergeFormats', () => {
  it('keeps a PSD asked for by a waiting export when an auto export replaces it', () => {
    expect(mergeFormats(['psd', 'jpeg'], ['jpeg'])).toEqual(['psd', 'jpeg'])
    expect(mergeFormats(['jpeg'], ['tiff'])).toEqual(['tiff', 'jpeg'])
  })
})
