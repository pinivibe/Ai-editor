/** A folder of photos the photographer works on (e.g. "Rubenfeld family shoot"). */
export interface Project {
  id: string
  name: string
  /** Where the folder was last found on this PC. */
  folder: string
  createdAt: string
  lastOpened: string
  /** The photo that was open last, to jump straight back to it. */
  lastPhoto?: string
  /** Filled in when listing: whether the folder is still there. */
  missing?: boolean
}
