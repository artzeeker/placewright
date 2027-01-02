import type { ReactNode } from 'react'

export type IconName =
  | 'folder'
  | 'folderPlus'
  | 'settings'
  | 'spark'
  | 'external'
  | 'trash'
  | 'refresh'
  | 'alert'
  | 'info'
  | 'check'
  | 'close'
  | 'plug'
  | 'database'
  | 'terminal'
  | 'arrowRight'
  | 'plus'
  | 'message'
  | 'send'
  | 'stop'
  | 'file'
  | 'filePlus'
  | 'copy'
  | 'filter'
  | 'pencil'
  | 'search'
  | 'shield'
  | 'shieldAlert'
  | 'hand'
  | 'fileEdit'
  | 'queueList'
  | 'code'
  | 'chevronRight'
  | 'chevronDown'
  | 'chevronUp'
  | 'listChecks'
  | 'wrapText'
  | 'columns'
  | 'git'
  | 'arrowUp'
  | 'arrowDown'
  | 'studio'
  | 'play'
  | 'camera'
  | 'panelLeft'
  | 'panelRight'
  | 'command'
  | 'chevronLeft'
  | 'sparkles'
  | 'cpu'
  | 'globe'
  | 'cube'
  | 'wand'
  | 'download'
  | 'more'
  | 'clock'
  | 'undo'
  | 'minus'
  | 'list'
  | 'tree'
  | 'volume'

const PATHS: Record<IconName, ReactNode> = {
  folder: (
    <path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.2l1.8 2h7A2.5 2.5 0 0 1 20.5 9.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" />
  ),
  folderPlus: (
    <>
      <path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.2l1.8 2h7A2.5 2.5 0 0 1 20.5 9.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9Z" />
      <path d="M12 11v5M9.5 13.5h5" />
    </>
  ),
  settings: (
    <>
      <path d="M4 6h10M18 6h2" />
      <circle cx="16" cy="6" r="2" />
      <path d="M4 12h2M10 12h10" />
      <circle cx="8" cy="12" r="2" />
      <path d="M4 18h9M17 18h3" />
      <circle cx="15" cy="18" r="2" />
    </>
  ),
  spark: (
    <>
      <path d="M12 3l1.6 4.7L18 9.3l-4.4 1.6L12 15.6l-1.6-4.7L6 9.3l4.4-1.6L12 3Z" />
      <path d="M18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z" />
    </>
  ),
  external: (
    <>
      <path d="M14 4h6v6M20 4l-8.5 8.5" />
      <path d="M18 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4.5" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M7 7l1 12a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-12" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  refresh: (
    <path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" />
  ),
  alert: (
    <>
      <path d="M12 4 3.5 18.5A1.4 1.4 0 0 0 4.7 20.6h14.6a1.4 1.4 0 0 0 1.2-2.1L12 4Z" />
      <path d="M12 9.5v4.5M12 17h.01" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5h.01" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  plug: (
    <path d="M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0V8ZM12 17v4" />
  ),
  database: (
    <>
      <ellipse cx="12" cy="5.5" rx="7" ry="3" />
      <path d="M5 5.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
      <path d="M5 11.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M12 15h5" />
    </>
  ),
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  message: (
    <path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 3V6a1 1 0 0 1 1-1Z" />
  ),
  send: <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  file: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  shieldAlert: (
    <>
      <path d="M12 3 5 6v5c0 4.4 2.9 8 7 10 4.1-2 7-5.6 7-10V6l-7-3Z" />
      <path d="M12 8.5v4M12 15.5h.01" />
    </>
  ),
  hand: (
    <>
      <path d="M18 11V6a2 2 0 0 0-4 0v5" />
      <path d="M14 10V4a2 2 0 0 0-4 0v6" />
      <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.3L3.3 16.9a2 2 0 0 1 2.8-2.8L7.5 15.5" />
    </>
  ),
  fileEdit: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4" />
      <path d="M14 3v5h5v2" />
      <path d="m18.5 13.5 2 2-5.5 5.5H13v-2l5.5-5.5Z" />
    </>
  ),
  queueList: (
    <>
      <path d="M4 6h12M4 10h10M4 14h6" />
      <path d="m14 18-3-3 3-3" />
      <path d="M11 15h6a3 3 0 0 0 3-3v-1" />
    </>
  ),
  code: (
    <>
      <path d="m8 6-6 6 6 6M16 6l6 6-6 6" />
      <path d="m14 4-4 16" />
    </>
  ),
  chevronRight: <path d="m9 6 6 6-6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronUp: <path d="m18 15-6-6-6 6" />,
  listChecks: (
    <>
      <path d="m3.5 6.5 1.5 1.5 3-3" />
      <path d="m3.5 12 1.5 1.5 3-3" />
      <path d="m3.5 17.5 1.5 1.5 3-3" />
      <path d="M11 6.5h9.5M11 12h9.5M11 17.5h9.5" />
    </>
  ),
  wrapText: (
    <>
      <path d="M3 6h18" />
      <path d="M3 12h15a3 3 0 0 1 0 6h-5" />
      <path d="m15 16-2 2 2 2" />
      <path d="M3 18h6" />
    </>
  ),
  columns: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 4v16" />
    </>
  ),
  git: (
    <>
      <circle cx="6" cy="6" r="2.2" />
      <circle cx="6" cy="18" r="2.2" />
      <circle cx="18" cy="8" r="2.2" />
      <path d="M6 8.2v7.6M18 10.2c0 4.2-5.2 4.4-11.5 5.1" />
    </>
  ),
  arrowUp: <path d="M12 19V5M6 11l6-6 6 6" />,
  arrowDown: (
    <>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </>
  ),
  studio: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M8 21h8M12 17v4" />
      <path d="m10 8 4 2.5-4 2.5V8Z" />
    </>
  ),
  play: <path d="M8 5v14l11-7L8 5Z" />,
  camera: (
    <>
      <path d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  panelLeft: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  panelRight: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </>
  ),
  command: (
    <path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" />
  ),
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  sparkles: (
    <>
      <path d="M9.5 4.5 11 8.8 15.3 10.3 11 11.8 9.5 16.1 8 11.8 3.7 10.3 8 8.8 9.5 4.5Z" />
      <path d="M17.5 13.5 18.2 15.5 20.2 16.2 18.2 16.9 17.5 18.9 16.8 16.9 14.8 16.2 16.8 15.5 17.5 13.5Z" />
      <path d="M17.5 5v3M16 6.5h3" />
    </>
  ),
  cpu: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="2.5" />
      <path d="M9.5 4v3M14.5 4v3M9.5 17v3M14.5 17v3M4 9.5h3M4 14.5h3M17 9.5h3M17 14.5h3" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.8 12h16.4M12 3.5c2.6 2.4 4 5.3 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.3-4-8.5s1.4-6.1 4-8.5Z" />
    </>
  ),
  cube: (
    <>
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="m12 12 8-4.5M12 12v9M12 12 4 7.5" />
    </>
  ),
  wand: (
    <>
      <path d="m4 20 11-11" />
      <path d="m15 5 4 4-2 2-4-4 2-2Z" />
      <path d="M6 4v2M5 5h2M19 14v2M18 15h2M10 3v1.5M9.25 3.75h1.5" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M5 19h14" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  filePlus: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5M12 12v6M9 15h6" />
    </>
  ),
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  list: (
    <>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  tree: (
    <>
      <path d="M4.5 5v14M4.5 9h4M4.5 15h4M8.5 9v6" />
      <path d="M11 7h9M11 12h9M11 17h9" />
    </>
  ),
  volume: (
    <>
      <path d="M4 10v4h3l4 3V7l-4 3H4Z" />
      <path d="M15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11" />
    </>
  )
}

export function Icon({
  name,
  size = 18,
  className
}: {
  name: IconName
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {PATHS[name]}
    </svg>
  )
}
