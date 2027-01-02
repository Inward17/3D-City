/** A remark about one building, kept with the city it stands in. */
export interface Comment {
  id: string;
  author: string;
  content: string;
  /** ISO 8601. */
  timestamp: string;
  type: 'note' | 'issue' | 'suggestion';
}

/** What has been said about each building, by its id. */
export type Comments = Record<string, Comment[]>;

const TYPES = ['note', 'issue', 'suggestion'];
/** More than anybody writes about one building. */
const MOST = 200;

const isComment = (c: Partial<Comment> | null): c is Comment => !!c && typeof c.id === 'string'
  && typeof c.content === 'string' && TYPES.includes(c.type as string) && !Number.isNaN(Date.parse(c.timestamp as string));

/** The comments in something read from a file or an older version: only whole ones, and only their own fields. */
export const commentsFrom = (list: unknown): Comment[] =>
  (Array.isArray(list) ? list.filter(isComment) : []).slice(0, MOST).map(c => ({
    id: c.id.slice(0, 100), author: String(c.author ?? 'You').slice(0, 100), content: c.content.slice(0, 2000),
    timestamp: c.timestamp, type: c.type
  }));

/** Only what was said about these buildings. */
export function commentsOn(locations: Array<{ id: string }>, all: Comments): Comments {
  const here = new Set(locations.map(l => l.id));
  return Object.fromEntries(Object.entries(all).filter(([id, list]) => here.has(id) && list.length > 0));
}

/**
 * Comments used to be entries of their own in localStorage, filed under the
 * building and, for a while, the project too. The second wins: it is newer.
 */
export function oldComments(projectId: string, locationIds: string[]): { found: Comments; keys: string[] } {
  const found: Comments = {};
  const keys: string[] = [];
  const kept = new Set(Object.keys(localStorage).filter(key => key.startsWith('comments-')));
  if (kept.size === 0) return { found, keys };
  for (const id of locationIds) {
    for (const key of [`comments-${id}`, `comments-${projectId}-${id}`]) {
      if (!kept.has(key)) continue;
      keys.push(key);
      try { found[id] = commentsFrom(JSON.parse(localStorage.getItem(key)!)); } catch { /* damaged: nothing to bring */ }
    }
  }
  return { found, keys };
}
