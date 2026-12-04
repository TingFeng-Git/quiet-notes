import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// No StrictMode: the Milkdown instance is imperative and should mount once.
createRoot(document.getElementById('root')!).render(<App />)
