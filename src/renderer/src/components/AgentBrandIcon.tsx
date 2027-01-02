import { useId } from 'react'

export type AgentBrandKind =
  | 'deepseek'
  | 'antigravity'
  | 'omp'
  | 'pi'
  | 'claude'
  | 'codex'
  | 'grok'
  | 'gemini'
  | 'opencode'
  | 'default'

export function resolveAgentBrand(agentId: string): AgentBrandKind {
  const id = agentId.toLowerCase()
  if (id.includes('deepseek')) return 'deepseek'
  if (id.includes('antigravity') || id === 'agy') return 'antigravity'
  if (id === 'omp' || id.includes('oh-my-pi')) return 'omp'
  if (id.includes('pi-acp') || id === 'pi') return 'pi'
  if (id.includes('claude')) return 'claude'
  if (id.includes('codex')) return 'codex'
  if (id.includes('grok')) return 'grok'
  if (id.includes('gemini')) return 'gemini'
  if (id.includes('opencode')) return 'opencode'
  return 'default'
}

interface AgentBrandIconProps {
  agentId: string
  name?: string
  size?: number
  className?: string
}

export function AgentBrandIcon({
  agentId,
  name,
  size = 18,
  className
}: AgentBrandIconProps): React.JSX.Element {
  const rawId = useId()
  const gid = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  const brand = resolveAgentBrand(agentId)

  const svgProps = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    'aria-hidden': true as const,
    'data-agent-brand': brand,
    className: className ? `agent-brand-icon ${className}` : 'agent-brand-icon'
  }

  switch (brand) {
    case 'deepseek':
      return (
        <svg {...svgProps}>
          <path
            d="M21.4 7.7c-.8-.1-1.5.2-2.1.7-.4.4-.9.6-1.4.5-.6-.1-1-.6-1.1-1.2-.1-.5-.5-.9-1.1-.8-.5.1-.8.6-.7 1.1.2 1.1-.2 2.2-1.1 2.9-.3-.5-.8-1-1.4-1.3-.9-.5-2-.7-3-.6-2.4.2-4.6 1.5-5.8 3.6-1.2 2.1-1.2 4.7-.1 6.8 1.2 2.2 3.6 3.5 6.2 3.4 2.8-.1 5.4-1.7 6.8-4.2.5-.9.9-1.9 1.1-3 .8-.1 1.6-.5 2.2-1.1.9-.9 1.4-2.1 1.4-3.4.1-.8-.1-1.8-.4-2.5-.1-.4-.3-.7-.5-.9Z"
            fill="#4D6BFE"
          />
          <path
            d="M6.4 13.8c1.2-.8 2.8-.7 3.9.2.9.8 1.2 2 .8 3.1-.4 1-1.3 1.7-2.4 1.9-1.3.2-2.7-.3-3.4-1.5-.7-1.1-.5-2.6.4-3.4l.7-.3Zm4.4-3.3c.6 0 1.1.5 1.1 1.1s-.5 1.1-1.1 1.1-1.1-.5-1.1-1.1.5-1.1 1.1-1.1Z"
            fill="#C7D2FE"
          />
          <path
            d="M19.8 5.2c.9-.1 1.7.4 2 1.2-1 .1-1.9.6-2.5 1.3-.5-.9-.6-2-.1-2.8.2.2.4.3.6.3Zm-2.7-.6c.7-.1 1.4.2 1.8.8-.8.2-1.5.7-1.9 1.4-.4-.7-.5-1.5-.2-2.2h.3Z"
            fill="#60A5FA"
          />
        </svg>
      )

    case 'antigravity':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient
              id={`agy-arch-${gid}`}
              x1="4"
              y1="20"
              x2="20"
              y2="5"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="32%" stopColor="#06B6D4" />
              <stop offset="56%" stopColor="#34A853" />
              <stop offset="76%" stopColor="#FBBC04" />
              <stop offset="100%" stopColor="#EA4335" />
            </linearGradient>
            <linearGradient
              id={`agy-core-${gid}`}
              x1="12"
              y1="4"
              x2="12"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#EA4335" stopOpacity="0.92" />
              <stop offset="40%" stopColor="#FBBC04" stopOpacity="0.88" />
              <stop offset="68%" stopColor="#38BDF8" stopOpacity="0.92" />
              <stop offset="100%" stopColor="#2563EB" stopOpacity="0.95" />
            </linearGradient>
          </defs>
          <path
            d="M4.2 19.6c2.2-1.2 3.3-4.6 4.5-8.4C9.7 7.9 10.6 4.6 12 4.6c1.4 0 2.3 3.3 3.3 6.6 1.2 3.8 2.3 7.2 4.5 8.4.5.3.2 1-.4.9-2.8-.4-4.7-2.6-6.2-5-.5-.8-1.9-.8-2.4 0-1.5 2.4-3.4 4.6-6.2 5-.6.1-.9-.6-.4-.9Z"
            fill={`url(#agy-arch-${gid})`}
          />
          <path
            d="M12 5.4c-.9 0-1.6 2.1-2.4 4.7-.9 3-1.8 5.9-3.2 7.5 1.9-.8 3.2-2.6 4.3-4.4.6-1 2-.9 2.6 0 1.1 1.8 2.4 3.6 4.3 4.4-1.4-1.6-2.3-4.5-3.2-7.5-.8-2.6-1.5-4.7-2.4-4.7Z"
            fill={`url(#agy-core-${gid})`}
            fillOpacity="0.65"
          />
        </svg>
      )

    case 'omp':
    case 'pi':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient
              id={`omp-pi-${gid}`}
              x1="4"
              y1="4"
              x2="20"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FF4FD8" />
              <stop offset="50%" stopColor="#9B6BFF" />
              <stop offset="100%" stopColor="#5CE1E6" />
            </linearGradient>
          </defs>
          <path
            d="M4.5 5.5h15v3.2h-2.9v11.1h-3.4V8.7h-2.9v7.2H6.9V8.7H4.5V5.5Z"
            fill={`url(#omp-pi-${gid})`}
          />
        </svg>
      )

    case 'claude':
      return (
        <svg {...svgProps}>
          <path
            d="M12 2.8v18.4M2.8 12h18.4M5.5 5.5l13 13M18.5 5.5l-13 13"
            stroke="#D97757"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2.2" fill="#D97757" />
        </svg>
      )

    case 'codex':
      return (
        <svg {...svgProps}>
          <path
            d="M12 3.2c1.6 0 3 .9 3.7 2.2 1.5.1 2.8 1 3.5 2.4.7 1.4.6 3-.3 4.3.7 1.4.6 3-.3 4.3-.9 1.3-2.4 2.1-4 2.1-.9 1.2-2.3 1.9-3.9 1.7-1.6-.2-2.9-1.2-3.5-2.7-1.5-.3-2.8-1.3-3.4-2.8-.6-1.5-.3-3.2.7-4.4-.5-1.5-.2-3.2.8-4.4 1-1.2 2.6-1.9 4.2-1.7.8-.7 1.6-1 2.5-1Z"
            stroke="#10A37F"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M12 7.5 16 9.8v4.4L12 16.5 8 14.2V9.8L12 7.5Z"
            stroke="#10A37F"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'grok':
      return (
        <svg {...svgProps}>
          <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.9" />
          <path
            d="M6.2 18.8 17.8 5.2"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      )

    case 'gemini':
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient
              id={`gemini-${gid}`}
              x1="4"
              y1="4"
              x2="20"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="55%" stopColor="#9B72CB" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.8c.8 5.3 3.9 8.4 9.2 9.2-5.3.8-8.4 3.9-9.2 9.2-.8-5.3-3.9-8.4-9.2-9.2 5.3-.8 8.4-3.9 9.2-9.2Z"
            fill={`url(#gemini-${gid})`}
          />
        </svg>
      )

    case 'opencode':
      return (
        <svg {...svgProps}>
          <rect
            x="3.5"
            y="4.5"
            width="17"
            height="15"
            rx="3.2"
            stroke="#A78BFA"
            strokeWidth="1.8"
          />
          <path
            d="M8.5 9.5 6 12l2.5 2.5M12.5 14.5h4"
            stroke="#A78BFA"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'default':
    default: {
      const label = name?.trim()
      if (label) {
        return (
          <svg {...svgProps}>
            <rect
              x="3.5"
              y="4.5"
              width="17"
              height="15"
              rx="3.2"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeOpacity="0.8"
            />
            <path
              d="m8 9.5 3 2.5-3 2.5M13 14.5h3"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )
      }
      return (
        <svg {...svgProps}>
          <rect
            x="3.5"
            y="4.5"
            width="17"
            height="15"
            rx="3.2"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeOpacity="0.8"
          />
          <path
            d="m8 9.5 3 2.5-3 2.5M13 14.5h3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    }
  }
}
