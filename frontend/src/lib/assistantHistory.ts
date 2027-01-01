import type { ContentBlock, Message } from './assistantApi';

/**
 * Keeping the conversation one the API will take: every tool call answered, and
 * no longer than it reads.
 */

export type ToolUse = ContentBlock & { type: 'tool_use'; id: string; name: string; input: unknown };
export const isToolUse = (b: ContentBlock): b is ToolUse =>
  b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string';

/** What follows a reply that ran out of room: an answer for each call it had begun. */
export function afterCut(content: ContentBlock[]): Message[] {
  const calls = content.filter(isToolUse);
  return calls.length === 0 ? [] : [{
    role: 'user',
    content: calls.map(({ id }) => ({
      type: 'tool_result' as const, tool_use_id: id, content: 'Not run: the reply was cut short.', is_error: true
    }))
  }];
}

/** The service takes 400 KB and 200 messages; this leaves room for the next answer's own reading. */
const MOST_CHARACTERS = 250_000;
const MOST_MESSAGES = 150;

/**
 * The end of the conversation that fits. Cut only where the person spoke, or a
 * tool's answer would be left without its call.
 */
export function inBounds(history: Message[], most = MOST_CHARACTERS): Message[] {
  let size = 0;
  let from = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    size += JSON.stringify(history[i]).length;
    if (size > most || history.length - i > MOST_MESSAGES) break;
    if (history[i].role === 'user' && typeof history[i].content === 'string') from = i;
  }
  return from === 0 ? history : history.slice(from);
}
