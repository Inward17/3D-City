import type { ReactNode } from 'react';
import { Brand } from './Mark';
import { DarkModeToggle } from './DarkModeToggle';

/** Header and page width shared by the pages outside the viewer. */
export function PageShell({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-[var(--rule)]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-8">
          <Brand />
          <div className="flex items-center gap-2">
            <DarkModeToggle />
            {actions}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8 sm:py-10">{children}</main>
    </div>
  );
}
