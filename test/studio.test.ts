import { describe, expect, it } from 'vitest'
import { fileUrlFor, photoKeyOf, photoStem, pickedKeys, storageName } from '../src/shared/studio'

describe('studio helpers', () => {
  it('matches an export back to its photo', () => {
    expect(photoStem('DSC_0012-Edit.jpg')).toBe('dsc_0012')
    expect(photoKeyOf('DSC 0012 copy (1).JPG')).toBe(photoKeyOf('dsc_0012.CR2'))
    expect(photoKeyOf('DSC_0012.jpg')).not.toBe(photoKeyOf('DSC_00123.jpg'))
  })
  it('names storage objects like the gallery site', () => {
    expect(storageName('שלום 1.jpg')).toBe('_____1.jpg')
    expect(fileUrlFor('https://x.co', 'galleries/a b/c.jpg')).toBe('https://x.co/functions/v1/b2-file?path=galleries/a%20b/c.jpg')
  })
  it('finds the photos a client hearted', () => {
    const rows = [
      { id: '1', original_filename: 'IMG_1.CR2' },
      { id: '2', original_filename: 'IMG_2.CR2' },
      { id: '3', original_filename: null }
    ]
    const picked = pickedKeys(rows, [{ photoId: '2', confirmed: true }, { photoId: '3', confirmed: false }, { photoId: '9', confirmed: true }])
    expect([...picked]).toEqual([photoKeyOf('IMG_2.CR2')])
  })
})
