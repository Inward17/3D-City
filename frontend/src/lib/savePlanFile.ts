import type { StoredProject } from './localRepo';
import { planFileName, StoredCity, toPlanFile } from './planFile';

/** Hand a plan to the browser as a download. */
export function savePlanFile(project: StoredProject, city: StoredCity): void {
  const url = URL.createObjectURL(new Blob([toPlanFile(project, city)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = planFileName(project.name);
  link.click();
  // The download has its own hold on the data once it has started.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
