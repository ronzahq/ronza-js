import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Banner } from './Banner.tsx';

createRoot(document.getElementById('root')!).render(<App />);
createRoot(document.getElementById('banner')!).render(<Banner />);
