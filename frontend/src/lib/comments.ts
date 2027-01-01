/** A remark about one building, kept in this browser beside the project. */
export interface Comment {
  id: string;
  author: string;
  content: string;
  /** ISO 8601. */
  timestamp: string;
  type: 'note' | 'issue' | 'suggestion';
}

const TYPES = ['note', 'issue', 'suggestion'];
const keyOf = (projectId: string, locationId: string) => `comments-${projectId}-${locationId}`;

const isComment = (c: Partial<Comment> | null): c is Comment => !!c && typeof c.id === 'string'
  && typeof c.content === 'string' && TYPES.includes(c.type as string) && !Number.isNaN(Date.parse(c.timestamp as string));

export function readComments(projectId: string, locationId: string): Comment[] {
  try {
    // They used to be filed under the building alone, which a copy of a project
    // shares with the original. Read from there until they are next saved.
    const saved = localStorage.getItem(keyOf(projectId, locationId)) ?? localStorage.getItem(`comments-${locationId}`);
    const list: unknown = JSON.parse(saved ?? '[]');
    return Array.isArray(list) ? list.filter(isComment) : [];
  } catch {
    return [];
  }
}

/** Throws when the browser has no room. */
export function writeComments(projectId: string, locationId: string, comments: Comment[]): void {
  localStorage.setItem(keyOf(projectId, locationId), JSON.stringify(comments));
}

/** With the project they were about. */
export function forgetComments(projectId: string): void {
  try {
    const own = Object.keys(localStorage).filter(key => key.startsWith(keyOf(projectId, '')));
    for (const key of own) localStorage.removeItem(key);
  } catch { /* no storage, so no comments */ }
}
