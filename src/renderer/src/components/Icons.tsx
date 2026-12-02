/**
 * Small line icons for the toolbar, drawn in the spirit of SF Symbols: 16px, 1.5px stroke,
 * round caps, and `currentColor` so they follow the button's text colour (and its disabled state).
 */
const PATHS = {
  undo: 'M6 4 3 7l3 3M3.5 7H10a3 3 0 0 1 0 6H8',
  redo: 'M10 4l3 3-3 3M12.5 7H6a3 3 0 0 0 0 6h2',
  zoom: 'M7 2.75a4.25 4.25 0 1 1 0 8.5 4.25 4.25 0 0 1 0-8.5zM10.2 10.2 13.5 13.5M5 7h4M7 5v4',
  compare: 'M2.5 3.5h4.5v9H2.5zM9 3.5h4.5v9H9z',
  before: 'M8 2.5v11M3.5 3.5h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
  pin: 'M8 14s-4.5-4.1-4.5-7.5a4.5 4.5 0 0 1 9 0C12.5 9.9 8 14 8 14zM8 5.25a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5z',
  pinOff: 'M8 14s-4.5-4.1-4.5-7.5a4.5 4.5 0 0 1 9 0C12.5 9.9 8 14 8 14zM2.5 2.5l11 11',
  copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7',
  more: 'M4 8h.01M8 8h.01M12 8h.01',
  gear:
    'M8 5.75a2.25 2.25 0 1 1 0 4.5 2.25 2.25 0 0 1 0-4.5zM8 1.75v1.5M8 12.75v1.5M3.6 3.6l1.06 1.06M11.34 11.34l1.06 1.06M1.75 8h1.5M12.75 8h1.5M3.6 12.4l1.06-1.06M11.34 4.66l1.06-1.06',
  share: 'M8 10V2.5M5.25 5.25 8 2.5l2.75 2.75M3.5 8.5v4a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-4',
  people: 'M6 7.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5zM1.75 13c0-2.2 1.9-3.75 4.25-3.75S10.25 10.8 10.25 13M10.5 3.2a2.25 2.25 0 0 1 0 4.1M12 9.6c1.3.5 2.25 1.7 2.25 3.4',
  folder: 'M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z',
  check: 'M3.5 8.5 6.5 11.5 12.5 4.5',
  brush: 'M10.5 2.5l3 3-6 6-3-3zM4.5 8.5c-1.5 0-2 1.2-2 2.5 0 1-.5 2-1 2.5 2 0 4.5-.5 4.5-3',
  chevron: 'M4.5 6.25 8 9.75l3.5-3.5'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 2.4 : 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
