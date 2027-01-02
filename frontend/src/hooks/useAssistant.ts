import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AssistantError, AssistantStatus, ContentBlock, Message, ToolResultBlock,
  getAssistantStatus, sendTurn
} from '../lib/assistantApi';
import { Ask, runTool } from '../lib/assistantTools';
import { afterCut, inBounds, isToolUse } from '../lib/assistantHistory';

/**
 * The conversation with the planning assistant, and the loop that drives it.
 *
 * Claude asks for tools; the tools run here, against the plan that is open;
 * their results go back; repeat until Claude has an answer. The loop lives in
 * the browser because that is where the plan lives - the backend only relays a
 * turn at a time and keeps the key.
 */

export type ChatEntry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  /** The plan changed. Shown so nothing happens to it silently. */
  | { kind: 'change'; text: string }
  | { kind: 'error'; text: string };

export interface PendingConfirmation extends Ask {
  answer: (approved: boolean) => void;
}

/**
 * Tool rounds allowed for one message before the loop stops and says so.
 * A planning question rarely needs more than a handful; this is a backstop
 * against a conversation spending money going round in circles.
 */
export const MAX_TOOL_ROUNDS = 12;

const textOf = (blocks: ContentBlock[]) =>
  blocks
    .filter((b): b is ContentBlock & { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text.trim())
    .filter(Boolean)
    .join('\n\n');

/** @param projectId the open project: its conversation, and any work in hand, ends with it. */
export function useAssistant(projectId: string | undefined) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);

  // The API history. Append-only: assistant turns go back exactly as received.
  const history = useRef<Message[]>([]);
  const abort = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  /** Which conversation this is; a turn that outlives its own changes nothing. */
  const conversation = useRef(0);
  const asking = useRef<PendingConfirmation | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await getAssistantStatus());
      setStatusError(null);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : 'The assistant service is not reachable.');
    }
  }, []);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);

  const confirm = useCallback((ask: Ask) =>
    new Promise<boolean>(resolve => {
      asking.current = {
        ...ask,
        answer: approved => { asking.current = null; setPending(null); resolve(approved); }
      };
      setPending(asking.current);
    }), []);

  const send = useCallback(async (text: string) => {
    const prompt = text.trim();
    if (!prompt || busy) return;

    const mine = conversation.current;
    const ended = () => conversation.current !== mine;
    const push = (entry: ChatEntry) => { if (!ended()) setEntries(list => [...list, entry]); };
    const remember = (...messages: Message[]) => {
      if (!ended()) history.current = [...history.current, ...messages];
    };

    push({ kind: 'user', text: prompt });
    const before = inBounds(history.current);
    history.current = before;
    remember({ role: 'user', content: prompt });
    stopped.current = false;
    setBusy(true);
    setActivity('Thinking…');

    try {
      for (let round = 0; ; round++) {
        abort.current = new AbortController();
        const turn = await sendTurn(history.current, abort.current.signal);
        if (ended()) break;

        const said = textOf(turn.content);
        if (said) push({ kind: 'assistant', text: said });

        if (turn.stop_reason === 'refusal') {
          // Left in, it would be declined again with every question after it.
          history.current = before;
          push({ kind: 'error', text: turn.stop_details?.explanation || 'The assistant declined that request.' });
          break;
        }
        remember({ role: 'assistant', content: turn.content });
        if (turn.stop_reason === 'max_tokens') {
          // A tool call cut off mid-way would run with half its arguments.
          remember(...afterCut(turn.content));
          push({ kind: 'error', text: 'The reply was cut short. Ask again more narrowly.' });
          break;
        }
        if (turn.stop_reason !== 'tool_use') break;

        // Every call gets a result, and they all go back in one message -
        // splitting them teaches the model to stop calling tools in parallel.
        const results: ToolResultBlock[] = [];
        for (const call of turn.content.filter(isToolUse)) {
          // Each still gets its result: one without would spoil the conversation.
          if (stopped.current || ended()) {
            results.push({ type: 'tool_result', tool_use_id: call.id, content: 'Stopped before this was done.', is_error: true });
            continue;
          }
          setActivity(activityFor(call.name));
          const outcome = await runTool(call.name, call.input, { confirm });
          results.push({ type: 'tool_result', tool_use_id: call.id, content: outcome.content, is_error: outcome.isError });
          if (outcome.change) push({ kind: 'change', text: outcome.change });
        }
        remember({ role: 'user', content: results });
        if (ended()) break;

        if (stopped.current) {
          push({ kind: 'error', text: 'Stopped.' });
          break;
        }
        if (round + 1 >= MAX_TOOL_ROUNDS) {
          push({ kind: 'error', text: 'That took more steps than expected, so I stopped. Ask a narrower question to continue.' });
          break;
        }
        setActivity('Thinking…');
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'TimeoutError') {
        push({ kind: 'error', text: 'The assistant took too long to answer. Ask again more narrowly.' });
      } else if (error instanceof DOMException && error.name === 'AbortError') {
        push({ kind: 'error', text: 'Stopped.' });
      } else if (error instanceof AssistantError) {
        push({ kind: 'error', text: error.message });
        if (error.status === 503) void refreshStatus();
      } else {
        push({ kind: 'error', text: 'The assistant service is not reachable. Is the backend running?' });
      }
    } finally {
      abort.current = null;
      setBusy(false);
      setActivity(null);
    }
  }, [busy, confirm, refreshStatus]);

  const stop = useCallback(() => {
    stopped.current = true;
    abort.current?.abort();
    // A pending confirmation is answered "no" rather than left hanging.
    asking.current?.answer(false);
  }, []);

  const reset = useCallback(() => {
    conversation.current++;
    stop();
    history.current = [];
    setEntries([]);
  }, [stop]);

  // Left running, it went on changing the plan after the page was closed.
  useEffect(() => reset, [projectId, reset]);

  return { status, statusError, refreshStatus, entries, busy, activity, pending, send, stop, reset };
}

/** What to show while a tool runs. */
function activityFor(tool: string): string {
  switch (tool) {
    case 'get_city_overview':
    case 'find_buildings':
    case 'find_roads': return 'Reading the plan…';
    case 'get_traffic_report': return 'Running the traffic model…';
    case 'get_crossings': return 'Comparing crossings…';
    case 'get_site_issues': return 'Checking gradients and zoning…';
    case 'remove_building':
    case 'set_crossing_style':
    case 'regrade_roads': return 'Waiting for your answer…';
    case 'focus_on_building': return 'Moving the camera…';
    default: return 'Updating the plan…';
  }
}
