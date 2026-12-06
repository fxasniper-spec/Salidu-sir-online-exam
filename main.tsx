import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

(window as unknown as {__PORTAL_APP_READY__?: boolean}).__PORTAL_APP_READY__ = true;
createRoot(document.getElementById('root')!).render(<App />);
