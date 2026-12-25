import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { StartFailurePage } from '@/components/StartFailurePage';
import { setLanguage } from '@/i18n';
import './index.css';

// The start failure window's page (#1321), loaded from disk: no daemon is there to serve it, to name the theme or to hold the language, so
// both come in the query
const root = document.getElementById('root');
const { startFailure } = window;
if (!root || !startFailure) throw new Error('start-failure.html runs only in the start failure window');
const params = new URLSearchParams(location.search);
const language = params.get('language') === 'pt' ? 'pt' : 'en';
setLanguage(language);
document.documentElement.lang = language;
document.documentElement.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
createRoot(root).render(<StrictMode><StartFailurePage bridge={startFailure} /></StrictMode>);
