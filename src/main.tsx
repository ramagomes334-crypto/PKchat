import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __pkDeferredInstallPrompt?: Event | null;
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__pkDeferredInstallPrompt = e;
});

window.addEventListener('appinstalled', () => {
  window.__pkDeferredInstallPrompt = null;
});

// Prevent mobile browsers from shifting outer window scroll on keyboard/focus changes
window.addEventListener('scroll', () => {
  if (window.scrollX !== 0 || window.scrollY !== 0) {
    window.scrollTo(0, 0);
  }
});

createRoot(document.getElementById('root')!).render(<App />);
