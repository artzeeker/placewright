import {
  resolveFileIconKind,
  resolveFolderIconKind,
  type FileIconKind,
  type FolderIconKind
} from '../lib/fileTypeIcons'

export { resolveFileIconKind, resolveFolderIconKind }
export type { FileIconKind, FolderIconKind }

const FOLDER_COLORS: Record<FolderIconKind, { body: string; front: string; tab: string }> = {
  src: { body: '#388e3c', front: '#4caf50', tab: '#66bb6a' },
  components: { body: '#ef6c00', front: '#ffa726', tab: '#ffb74d' },
  lib: { body: '#00796b', front: '#26a69a', tab: '#4db6ac' },
  styles: { body: '#3949ab', front: '#5c6bc0', tab: '#7986cb' },
  tests: { body: '#00897b', front: '#26a69a', tab: '#4db6ac' },
  assets: { body: '#f5a623', front: '#ffca28', tab: '#ffd54f' },
  server: { body: '#d84315', front: '#ff7043', tab: '#ff8a65' },
  client: { body: '#0288d1', front: '#29b6f6', tab: '#4fc3f7' },
  shared: { body: '#7b1fa2', front: '#ab47bc', tab: '#ba68c8' },
  config: { body: '#546e7a', front: '#78909c', tab: '#90a4ae' },
  scripts: { body: '#1976d2', front: '#42a5f5', tab: '#64b5f6' },
  default: { body: '#607d8b', front: '#90a4ae', tab: '#b0bec5' }
}

function renderFileGlyph(kind: FileIconKind): React.JSX.Element {
  switch (kind) {
    case 'luau':
    case 'luau-server':
    case 'luau-client': {
      const fill =
        kind === 'luau-server' ? '#26c6da' : kind === 'luau-client' ? '#66bb6a' : '#29b6f6'
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="2.5" transform="rotate(-14 12 12)" fill={fill} />
          <rect x="12.2" y="7" width="3.8" height="3.8" rx="0.8" transform="rotate(-14 14.1 8.9)" fill="#151515" />
        </>
      )
    }
    case 'lua':
      return (
        <>
          <circle cx="12" cy="12.5" r="8" fill="#42a5f5" />
          <circle cx="15" cy="9.2" r="2.2" fill="#e3f2fd" />
          <circle cx="18.2" cy="5.8" r="1.8" fill="#90caf9" />
        </>
      )
    case 'roblox-place':
      return (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3" transform="rotate(-12 12 12)" fill="#ef5350" />
          <rect x="9.6" y="9.6" width="4.8" height="4.8" rx="0.6" transform="rotate(-12 12 12)" fill="#fff3e0" />
        </>
      )
    case 'roblox-model':
      return (
        <>
          <path d="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3Z" fill="#26c6da" />
          <path d="M12 3v9l8-4.5L12 3Z" fill="#80deea" />
          <path d="M12 12v9l8-4.5v-9L12 12Z" fill="#0097a7" />
        </>
      )
    case 'rojo':
      return (
        <>
          <rect x="3" y="3" width="18" height="18" rx="4" fill="#e53935" />
          <path d="M8 17V7h4.2c2.1 0 3.3 1.1 3.3 2.9 0 1.3-.7 2.2-1.8 2.6L16 17h-2.3l-2-4H10.2v4H8Zm2.2-5.8h1.8c.9 0 1.4-.4 1.4-1.2 0-.8-.5-1.2-1.4-1.2h-1.8v2.4Z" fill="#fff" />
        </>
      )
    case 'wally':
      return (
        <>
          <path d="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3Z" fill="#ef5350" />
          <path d="M7.5 9.5 9.3 15.5h1.5L12 11.4l1.2 4.1h1.5l1.8-6h-1.6l-1 4-1.2-4h-1.4l-1.2 4-1-4H7.5Z" fill="#fff" />
        </>
      )
    case 'toolchain':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" fill="#90a4ae" />
          <path d="M12 7.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Zm0 2.6a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z" fill="#263238" />
        </>
      )
    case 'typescript':
      return (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2.5" fill="#3178c6" />
          <path d="M10.8 11.7H8.9V17H7.1v-5.3H5.2v-1.5h5.6v1.5Zm1.6 3.5c.4.3 1 .5 1.7.5.7 0 1.1-.2 1.1-.6 0-.4-.3-.6-1.2-.9-1.4-.4-2.2-1-2.2-2.2 0-1.3 1.1-2.1 2.7-2.1.8 0 1.5.2 2 .4l-.4 1.4c-.4-.2-1-.4-1.6-.4-.6 0-1 .2-1 .6 0 .4.4.6 1.3.9 1.4.5 2.1 1.1 2.1 2.2 0 1.3-1 2.2-2.9 2.2-.9 0-1.7-.2-2.2-.6l.6-1.4Z" fill="#fff" />
        </>
      )
    case 'typescript-test':
      return (
        <>
          <path d="M9 3h6v2h-1v4.4l4.8 8.3A2 2 0 0 1 17 20.7H7a2 2 0 0 1-1.8-3L10 9.4V5H9V3Z" fill="#26a69a" />
          <path d="M8.5 15h7l1.6 2.8a.6.6 0 0 1-.5.9H7.4a.6.6 0 0 1-.5-.9L8.5 15Z" fill="#80cbc4" />
        </>
      )
    case 'react':
      return (
        <>
          <circle cx="12" cy="12" r="2.1" fill="#00bcd4" />
          <ellipse cx="12" cy="12" rx="9" ry="3.7" stroke="#00bcd4" strokeWidth="1.4" fill="none" />
          <ellipse cx="12" cy="12" rx="9" ry="3.7" transform="rotate(60 12 12)" stroke="#00bcd4" strokeWidth="1.4" fill="none" />
          <ellipse cx="12" cy="12" rx="9" ry="3.7" transform="rotate(120 12 12)" stroke="#00bcd4" strokeWidth="1.4" fill="none" />
        </>
      )
    case 'javascript':
      return (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2.5" fill="#f7df1e" />
          <path d="M11.6 10.2v4.6c0 1.9-1.1 2.7-2.7 2.7-.7 0-1.3-.2-1.7-.5l.6-1.4c.3.2.6.4 1 .4.6 0 1-.3 1-1.1v-4.7h1.8Zm2 5c.4.3 1 .5 1.7.5.7 0 1.1-.2 1.1-.6 0-.4-.3-.6-1.2-.9-1.4-.4-2.1-1-2.1-2.2 0-1.2 1-2.1 2.6-2.1.8 0 1.4.2 1.9.4l-.4 1.4c-.4-.2-.9-.4-1.5-.4-.6 0-.9.2-.9.6 0 .4.3.6 1.2.9 1.4.5 2.1 1.1 2.1 2.2 0 1.3-1 2.2-2.8 2.2-.9 0-1.7-.2-2.2-.6l.5-1.4Z" fill="#212121" />
        </>
      )
    case 'css':
      return (
        <>
          <path d="M4 3h16l-1.5 16.5L12 21.5 5.5 19.5 4 3Z" fill="#42a5f5" />
          <path d="M12 4.8v14.8l5-1.4L18.2 4.8H12Z" fill="#1e88e5" />
          <path d="M7.5 8h9l-.3 2.4H9.6l.2 2h6.2l-.5 4.2-3.5 1-3.5-1-.2-2.2h2l.1.9 1.6.4 1.6-.4.2-1.7H8L7.5 8Z" fill="#fff" />
        </>
      )
    case 'html':
      return (
        <>
          <path d="M4 3h16l-1.5 16.5L12 21.5 5.5 19.5 4 3Z" fill="#e44d26" />
          <path d="M12 4.8v14.8l5-1.4L18.2 4.8H12Z" fill="#f16529" />
          <path d="M7.5 8h9l-.2 2H9.7l.2 2h6.2l-.5 4.4-3.6 1-3.6-1-.2-2.3h2l.1.9 1.7.5 1.7-.5.2-1.8H8L7.5 8Z" fill="#fff" />
        </>
      )
    case 'json':
      return (
        <path
          d="M8.5 5c-1.8 0-2.5 1-2.5 2.6v2.1c0 1-.5 1.6-1.5 1.8v1c1 .2 1.5.8 1.5 1.8v2.1c0 1.6.7 2.6 2.5 2.6v-1.8c-.7 0-.9-.4-.9-1.2v-1.9c0-1.1-.4-1.8-1.2-2.1.8-.3 1.2-1 1.2-2.1V8c0-.8.2-1.2.9-1.2V5Zm7 0v1.8c.7 0 .9.4.9 1.2v1.9c0 1.1.4 1.8 1.2 2.1-.8.3-1.2 1-1.2 2.1V16c0 .8-.2 1.2-.9 1.2V19c1.8 0 2.5-1 2.5-2.6v-2.1c0-1 .5-1.6 1.5-1.8v-1c-1-.2-1.5-.8-1.5-1.8V7.6C18 6 17.3 5 15.5 5Z"
          fill="#fbc02d"
        />
      )
    case 'npm':
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" fill="#cb3837" />
          <path d="M6.5 8.5h11v7h-3v-5h-2.2v5H6.5v-7Z" fill="#fff" />
        </>
      )
    case 'markdown':
      return (
        <>
          <rect x="2.5" y="5.5" width="19" height="13" rx="2.2" fill="#42a5f5" />
          <path d="M5.5 15V9h2l1.8 2.4L11.1 9h2v6h-1.8v-3.2L9.3 14.3 7.3 11.8V15H5.5Zm10.7 0-2.6-3h1.8V9h1.6v3h1.8l-2.6 3Z" fill="#111" />
        </>
      )
    case 'config':
      return (
        <>
          <path
            d="M12 3.2 14.1 5l2.7-.2.9 2.6 2.4 1.2-.5 2.7 1.4 2.3-1.8 2 .2 2.7-2.6.9-1.2 2.4-2.7-.5-2.3 1.4-2-1.8-2.7.2-.9-2.6-2.4-1.2.5-2.7-1.4-2.3 1.8-2-.2-2.7 2.6-.9L9 4.5l2.7.5L12 3.2Z"
            fill="#90a4ae"
          />
          <circle cx="12" cy="12" r="3.4" fill="#1e2428" />
        </>
      )
    case 'git':
      return (
        <>
          <rect x="5" y="5" width="14" height="14" rx="2.5" transform="rotate(45 12 12)" fill="#f05032" />
          <circle cx="12" cy="8.5" r="1.4" fill="#fff" />
          <circle cx="12" cy="15.5" r="1.4" fill="#fff" />
          <circle cx="15.5" cy="12" r="1.4" fill="#fff" />
          <path d="M12 9.5v4.8M12 9.5l2.8 2.2" stroke="#fff" strokeWidth="1.2" />
        </>
      )
    case 'shell':
      return (
        <>
          <rect x="3" y="4.5" width="18" height="15" rx="2.2" fill="#546e7a" />
          <path d="m7 9 3.5 3L7 15m5 0h5" stroke="#a5d6a7" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </>
      )
    case 'xml':
      return (
        <path
          d="m8.2 7-4.7 5 4.7 5 1.4-1.4L6.2 12l3.4-3.6L8.2 7Zm7.6 0-1.4 1.4 3.4 3.6-3.4 3.6 1.4 1.4 4.7-5-4.7-5ZM13 6l-2.8 12h1.7l2.8-12H13Z"
          fill="#66bb6a"
        />
      )
    case 'image':
      return (
        <>
          <rect x="3" y="4.5" width="18" height="15" rx="2.2" fill="#26a69a" />
          <circle cx="8.5" cy="9.2" r="1.8" fill="#fff59d" />
          <path d="m5 17 4.2-4.6 3.1 3.3 2.4-2.5L19 17H5Z" fill="#e0f2f1" />
        </>
      )
    case 'model3d':
      return (
        <>
          <path d="M12 3 20 7.6v8.8L12 21l-8-4.6V7.6L12 3Z" fill="#ab47bc" />
          <path d="M12 3v9l8-4.4L12 3Z" fill="#ce93d8" />
          <path d="M12 12v9l8-4.6V7.6L12 12Z" fill="#8e24aa" />
        </>
      )
    case 'audio':
      return (
        <path
          d="M14 4v9.2a3.3 3.3 0 1 0 1.8 3V8.2l3.2.8V5.6L14 4Z"
          fill="#ff7043"
        />
      )
    case 'license':
      return (
        <>
          <circle cx="12" cy="9.5" r="5" fill="#fbc02d" />
          <path d="M9.5 13.8 8.3 20l3.7-2 3.7 2-1.2-6.2" fill="#f9a825" />
          <circle cx="12" cy="9.5" r="2.2" fill="#fff8e1" />
        </>
      )
    case 'text':
      return (
        <>
          <path d="M6 3h8l4 4v14H6V3Z" fill="#90a4ae" />
          <path d="M14 3v4h4" fill="#cfd8dc" />
          <path d="M8.5 11h7m-7 3h7m-7 3h4.5" stroke="#263238" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )
    case 'file':
    default:
      return (
        <>
          <path d="M6 3h8l4 4v14H6V3Z" fill="#78909c" />
          <path d="M14 3v4h4" fill="#b0bec5" />
        </>
      )
  }
}

export function FileTypeIcon({
  path,
  size = 14,
  className = ''
}: {
  path: string
  size?: number
  className?: string
}): React.JSX.Element {
  const kind = resolveFileIconKind(path)
  return (
    <svg
      className={`file-type-icon ${className}`.trim()}
      data-file-icon={kind}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {renderFileGlyph(kind)}
    </svg>
  )
}

export function FolderTypeIcon({
  path,
  open = false,
  size = 14,
  className = ''
}: {
  path: string
  open?: boolean
  size?: number
  className?: string
}): React.JSX.Element {
  const kind = resolveFolderIconKind(path)
  const palette = FOLDER_COLORS[kind]
  return (
    <svg
      className={`file-type-icon ${className}`.trim()}
      data-folder-icon={kind}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {open ? (
        <>
          <path
            d="M3 7.2A2.2 2.2 0 0 1 5.2 5h4l2 2h7.6A2.2 2.2 0 0 1 21 9.2v1.3H5.2L3 16.5V7.2Z"
            fill={palette.body}
          />
          <path
            d="M4.8 10.6h16.6a1.4 1.4 0 0 1 1.3 1.8l-1.9 5.6a2 2 0 0 1-1.9 1.4H4.2a1.4 1.4 0 0 1-1.3-1.8l1.9-7Z"
            fill={palette.front}
          />
        </>
      ) : (
        <>
          <path
            d="M3 7.2A2.2 2.2 0 0 1 5.2 5h4l2 2h7.6A2.2 2.2 0 0 1 21 9.2v8.6A2.2 2.2 0 0 1 18.8 20H5.2A2.2 2.2 0 0 1 3 17.8V7.2Z"
            fill={palette.front}
          />
          <path
            d="M3 7.2A2.2 2.2 0 0 1 5.2 5h4l2 2H3v.2Z"
            fill={palette.tab}
          />
          <path
            d="M3 9h18v1.2H3z"
            fill={palette.body}
            opacity="0.28"
          />
        </>
      )}
    </svg>
  )
}
