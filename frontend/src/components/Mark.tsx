import { Link } from 'react-router-dom';

/** The app's mark: three blocks of a skyline, as in the favicon. */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="h-6 w-6 shrink-0" aria-hidden="true">
      <rect width="32" height="32" rx="4" fill="var(--accent)" />
      <rect x="6" y="15" width="5" height="11" fill="var(--paper)" />
      <rect x="13.5" y="7" width="5" height="19" fill="var(--paper)" />
      <rect x="21" y="11" width="5" height="15" fill="var(--paper)" fillOpacity=".75" />
    </svg>
  );
}

/** Mark and name, linked home. */
export function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2.5 font-display text-[15px] font-semibold tracking-tight" style={{ fontStretch: '112%' }}>
      <Mark />
      3D City Planner
    </Link>
  );
}
