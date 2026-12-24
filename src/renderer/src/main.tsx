import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'highlight.js/styles/github-dark-dimmed.css'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import './styles.css'
import './styles/studio-shell-enhancements.css'

const container = document.getElementById('root')
if (!container) {
  throw new Error('Root element was not found.')
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary scope="Placewright">
      <App />
    </ErrorBoundary>
  </StrictMode>
)
