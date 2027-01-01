import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router';
import { Landing } from './features/landing/Landing';
import { useDarkMode } from './hooks/useDarkMode';

// Only the landing page comes with the first download: the 3D view and the map
// are most of the code, and it needs neither.
const Dashboard = lazy(() => import('./features/dashboard/Dashboard').then(m => ({ default: m.Dashboard })));
const ProjectCreation = lazy(() => import('./components/ProjectCreation').then(m => ({ default: m.ProjectCreation })));
const EditProject = lazy(() => import('./components/EditProject').then(m => ({ default: m.EditProject })));
const CityViewer = lazy(() => import('./components/CityViewer').then(m => ({ default: m.CityViewer })));

/**
 * Routes.
 *
 * There is no sign-in: every project lives in the browser's own storage (see
 * lib/localRepo). The app previously wrapped these routes in an auth guard
 * backed by Supabase, which needed VITE_SUPABASE_* environment variables — the
 * deployed build threw on the missing values before React ever rendered.
 * The guard and the /auth screen went with it.
 */
function App() {
  // Initialize dark mode
  useDarkMode();

  return (
    <BrowserRouter>
      <Suspense fallback={<p role="status" className="grid min-h-screen place-content-center text-sm text-[var(--muted)]">Loading…</p>}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/projects" element={<Dashboard />} />
        <Route path="/create" element={<ProjectCreation />} />
        <Route path="/edit/:id" element={<EditProject />} />
        <Route path="/project/:id" element={<CityViewer />} />
        {/* Anything unknown, including the old /auth path, goes home. */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
