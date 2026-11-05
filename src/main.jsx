import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import CanvasErrorBoundary from './runtime/CanvasErrorBoundary.jsx'
import './design/tokens.css'
import './styles.css'
import './shell/shell.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <CanvasErrorBoundary><App /></CanvasErrorBoundary>
  </React.StrictMode>
)
