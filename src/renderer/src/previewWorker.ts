// Runs the preview adjustments off the UI thread.
import { renderPreview, type PreviewLayer } from '../../shared/preview'

interface Job {
  id: number
  pixels: Uint8ClampedArray
  layers: PreviewLayer[]
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id, pixels, layers } = e.data
  renderPreview(pixels, layers)
  ;(self as unknown as Worker).postMessage({ id, pixels }, [pixels.buffer])
}
