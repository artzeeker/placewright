import { useEffect, useRef } from 'react'
import type { Project } from '@shared/contracts'
import { StudioView } from './StudioView'

interface StudioDialogProps {
  project: Project | null
  suppressEscape?: boolean
  onClose: () => void
  onGoProjects: () => void
  onOpenThumbnailTester: () => void
  onOpenPromoStudio: () => void
}

export function StudioDialog({
  project,
  suppressEscape = false,
  onClose,
  onGoProjects,
  onOpenThumbnailTester,
  onOpenPromoStudio
}: StudioDialogProps): React.JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const focusTimer = requestAnimationFrame(() => closeRef.current?.focus())
    return () => cancelAnimationFrame(focusTimer)
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !suppressEscape) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose, suppressEscape])

  return (
    <div
      className="studio-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <section
        className="studio-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="studio-dialog-title"
        data-testid="studio-dialog"
        tabIndex={-1}
      >
        <StudioView
          embedded
          project={project}
          onGoProjects={onGoProjects}
          onClose={onClose}
          closeButtonRef={closeRef}
          onOpenThumbnailTester={onOpenThumbnailTester}
          onOpenPromoStudio={onOpenPromoStudio}
        />
      </section>
    </div>
  )
}
