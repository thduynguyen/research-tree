import { createRoot } from 'react-dom/client';
import { App } from './components/App';
import { AddPage } from './components/AddPage';
import { inPopup } from './tabs';
import 'katex/dist/katex.min.css';
import './styles.css';

if (inPopup) document.documentElement.classList.add('in-popup');
createRoot(document.getElementById('root')!).render(inPopup ? <AddPage /> : <App />);
