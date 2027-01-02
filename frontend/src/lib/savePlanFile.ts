import type { StoredProject } from './localRepo';
import { planFileName, StoredCity, toPlanFile } from './planFile';

/** Hand a plan to the browser as a download. */
export const savePlanFile = (project: StoredProject, city: StoredCity): void =>
  saveFile(toPlanFile(project, city), planFileName(project.name));

/** Hand some JSON to the person as a download. */
export function saveFile(contents: string, name: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The download has its own hold on the data once it has started.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
