import type { DemPatch } from './demGround';

/**
 * Uploaded ground, kept per project.
 *
 * In IndexedDB rather than with the rest: one project's ground is 640 kB, and
 * localStorage holds about 5 MB for everything.
 */
const STORE = 'ground';

function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open('city3d.ground', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const work = db.transaction(STORE, mode);
      const request = act(work.objectStore(STORE));
      // Only once it is committed: a full disk fails after the request succeeds.
      work.oncomplete = () => { db.close(); resolve(request.result); };
      work.onabort = () => { db.close(); reject(work.error); };
    };
  });
}

export const demStore = {
  get: (projectId: string): Promise<DemPatch | undefined> => run('readonly', s => s.get(projectId)),
  put: (projectId: string, patch: DemPatch) => run('readwrite', s => s.put(patch, projectId)),
  remove: (projectId: string) => run('readwrite', s => s.delete(projectId))
};
