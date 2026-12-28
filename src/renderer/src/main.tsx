import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/noto-sans-thai'
import './styles/tokens.css'
import './styles.css'
import './styles/primitives.css'
import './styles/studio-shell-enhancements.css'
import './styles/workspace-shell.css'
import App from './App'
import { ErrorBoundary } from './components/ErrorBoundary'

const container = document.getElementById('root')
if (!container) {
  throw new Error('Root element was not found.')
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary scope="Roblue">
      <App />
    </ErrorBoundary>
  </StrictMode>
)
