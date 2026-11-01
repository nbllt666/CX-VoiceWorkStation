import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'dockview-core/dist/styles/dockview.css'
import './styles/tokens.css'
import './styles/global.css'
import { App } from './app/App'

const container = document.getElementById('root')
if (!container) {
  throw new Error('缺少 #root 挂载点')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
