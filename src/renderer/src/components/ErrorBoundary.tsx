import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
  scope?: string
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.scope ?? 'app'}]`, error, info.componentStack)
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null })
  }

  private readonly handleReload = (): void => {
    window.location.reload()
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) {
      return this.props.children
    }

    const label = this.props.scope ? `${this.props.scope} view` : 'Placewright'
    return (
      <div className="error-boundary" role="alert" data-testid="error-boundary">
        <div className="error-boundary__card">
          <h2 className="error-boundary__title">Something went wrong in {label}</h2>
          <p className="error-boundary__message">
            {error.message || 'An unexpected rendering error occurred.'}
          </p>
          <div className="error-boundary__actions">
            <button type="button" className="btn btn--primary" onClick={this.handleReset}>
              Try again
            </button>
            <button type="button" className="btn" onClick={this.handleReload}>
              Reload app
            </button>
          </div>
        </div>
      </div>
    )
  }
}
