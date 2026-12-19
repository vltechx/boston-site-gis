// Entry point: the equivalent of Angular's main.ts calling bootstrapApplication(AppComponent).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './index.css'; // Vite injects imported CSS into the page

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('index.html is missing <div id="root">');

createRoot(rootElement).render(
  // Dev-only checks: React renders components and runs effects twice to expose
  // side effects that aren't cleaned up. Nothing runs twice in the production build.
  <StrictMode>
    <App />
  </StrictMode>,
);
