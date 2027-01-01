/**
 * Where the assistant's server is, or null when this build has none.
 *
 * A hosted copy of the site has no server of its own, and must not go looking
 * for one on the visitor's computer: the browser would ask them to allow it.
 */
export const ASSISTANT_API: string | null =
  (import.meta.env?.VITE_API_BASE as string | undefined) ||
  (import.meta.env?.DEV ? 'http://localhost:8000/api/v1' : null);

/**
 * The planning assistant's half of the wire.
 *
 * The browser never talks to Claude directly - the key lives on the backend,
 * along with the system prompt and the tool definitions. What comes back is
 * Claude's turn, block for block, and it has to go back on the next request
 * exactly as it arrived: thinking blocks carry signatures the API checks, so
 * the conversation is append-only from the browser's side too.
 *
 * These types describe the backend's contract, which mirrors the API's own
 * message shapes. Only the fields the viewer reads are named; every block keeps
 * the rest of what it was sent with, so nothing is lost when it is echoed back.
 */

export type ContentBlock =
  | { type: 'text'; text: string; [field: string]: unknown }
  | { type: 'tool_use'; id: string; name: string; input: unknown; [field: string]: unknown }
  | { type: string; [field: string]: unknown };

export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export interface Message {
  role: 'user' | 'assistant';
  content: string | Array<ContentBlock | ToolResultBlock>;
}

export interface Turn {
  content: ContentBlock[];
  stop_reason: 'end_turn' | 'tool_use' | 'max_tokens' | 'pause_turn' | 'refusal' | string | null;
  stop_details: { category?: string | null; explanation?: string | null } | null;
  model: string;
}

export interface AssistantStatus {
  configured: boolean;
  model: string;
}

/** An error the backend explained, with its message ready to show. */
export class AssistantError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A server that is there answers at once. */
const STATUS_LIMIT_MS = 8_000;
/** A little longer than the server gives Claude, so that its own explanation arrives. */
const TURN_LIMIT_MS = 280_000;

async function readError(response: Response): Promise<AssistantError> {
  let detail = `The assistant service returned ${response.status}.`;
  try {
    const body = await response.json();
    if (typeof body?.detail === 'string') detail = body.detail;
  } catch {
    /* not JSON; keep the status line */
  }
  return new AssistantError(detail, response.status);
}

export async function getAssistantStatus(apiBase = ASSISTANT_API): Promise<AssistantStatus> {
  if (!apiBase) return { configured: false, model: '' };
  const response = await fetch(`${apiBase}/assistant/status`, { signal: AbortSignal.timeout(STATUS_LIMIT_MS) });
  if (!response.ok) throw await readError(response);
  const status = await response.json() as Partial<AssistantStatus> | null;
  return { configured: status?.configured === true, model: String(status?.model ?? '') };
}

export async function sendTurn(
  messages: Message[],
  signal?: AbortSignal,
  apiBase = ASSISTANT_API
): Promise<Turn> {
  const response = await fetch(`${apiBase}/assistant/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal: AbortSignal.any([AbortSignal.timeout(TURN_LIMIT_MS), ...(signal ? [signal] : [])])
  });
  if (!response.ok) throw await readError(response);
  const turn = await response.json() as Partial<Turn> | null;
  const blocks = turn?.content;
  if (!Array.isArray(blocks) || blocks.some(b => typeof b?.type !== 'string')) {
    throw new AssistantError('The assistant service sent something unreadable. Try again.', 502);
  }
  return { content: blocks, stop_reason: turn?.stop_reason ?? null, stop_details: turn?.stop_details ?? null, model: turn?.model ?? '' };
}
