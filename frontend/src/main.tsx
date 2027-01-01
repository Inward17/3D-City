import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* A plain link and not the router's, so that following it starts the app afresh. */}
    <ErrorBoundary
      fallback={
        <main role="alert" className="mx-auto grid min-h-screen max-w-md content-center gap-4 p-6">
          <h1 className="font-display text-2xl font-semibold">Something went wrong on this page</h1>
          <p className="text-sm text-[var(--muted)]">Your projects are still saved in this browser.</p>
          <div className="flex gap-3">
            <button type="button" onClick={() => location.reload()} className="btn-primary">Reload</button>
            <a href="/projects" className="btn-ghost">Go to projects</a>
          </div>
        </main>
      }
    >
      <App />
    </ErrorBoundary>
  </StrictMode>
);
