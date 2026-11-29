import type { Api } from '../../preload'

declare global {
  interface Window {
    api: Api
  }
}

export const api = window.api
export type { AppSettings, ExportStatus } from '../../preload'
