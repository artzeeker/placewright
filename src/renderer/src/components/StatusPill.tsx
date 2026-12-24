import type { ReactNode } from 'react'

export type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'accent'

export function StatusPill({
  tone = 'neutral',
  children,
  dot = false,
  className = ''
}: {
  tone?: Tone
  children: ReactNode
  dot?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <span className={`pill pill--${tone} ${className}`.trim()}>
      {dot ? <span className="pill__dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
