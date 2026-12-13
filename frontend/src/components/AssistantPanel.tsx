import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Sparkles, X, ArrowUp, Square, RotateCcw, Check, AlertCircle, KeyRound } from 'lucide-react';
import type { useAssistant } from '../hooks/useAssistant';

type Assistant = ReturnType<typeof useAssistant>;

/** Starting points that show what the assistant can actually do with this plan. */
const SUGGESTIONS = [
  'Where is the worst congestion right now, and why?',
  'Which roads are too steep to build, and what would fixing them cost?',
  'Compare signals and a roundabout at the busiest crossing.',
  'Add a school close to the residential buildings.'
];

/**
 * Just enough formatting for a chat reply: paragraphs, bullet and numbered
 * lists, and **bold**. Built from elements rather than injected HTML, so a
 * reply can never put markup on the page.
 */
function Rich({ text }: { text: string }) {
  const inline = (line: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**')
        ? <strong key={i} className="font-semibold text-slate-900 dark:text-white">{part.slice(2, -2)}</strong>
        : <Fragment key={i}>{part}</Fragment>
    );

  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (!list) return;
    const Tag = list.ordered ? 'ol' : 'ul';
    blocks.push(
      <Tag key={blocks.length} className={`ml-4 flex flex-col gap-1 ${list.ordered ? 'list-decimal' : 'list-disc'} marker:text-slate-400`}>
        {list.items.map((item, i) => <li key={i}>{inline(item)}</li>)}
      </Tag>
    );
    list = null;
  };

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = !!numbered;
      if (list && list.ordered !== ordered) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]);
      continue;
    }
    flush();
    if (line) blocks.push(<p key={blocks.length}>{inline(line)}</p>);
  }
  flush();

  return <div className="flex flex-col gap-2">{blocks}</div>;
}

function SetupNotice({ assistant }: { assistant: Assistant }) {
  const unreachable = !!assistant.statusError;
  return (
    <div className="flex flex-col gap-3 px-4 pb-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
      <p className="flex items-start gap-2">
        {unreachable
          ? <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          : <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-500" />}
        <span>
          {unreachable
            ? 'The assistant runs on the backend, which is not reachable. Start the backend and check again.'
            : 'The assistant needs a Claude API key on the backend. The key stays there; the browser never sees it.'}
        </span>
      </p>
      {!unreachable && (
        <ol className="ml-4 flex list-decimal flex-col gap-1.5 marker:text-slate-400">
          <li>
            Add a line to <code className="rounded bg-slate-900/[0.06] px-1 py-0.5 font-mono text-[11px] dark:bg-white/10">backend/.env</code>:
            <code className="mt-1 block rounded bg-slate-900/[0.06] px-2 py-1 font-mono text-[11px] dark:bg-white/10">ANTHROPIC_API_KEY=your-key</code>
          </li>
          <li>Restart the backend.</li>
        </ol>
      )}
      <button type="button" onClick={() => void assistant.refreshStatus()} className="btn-ghost self-start !py-1.5 text-xs">
        <RotateCcw className="h-3.5 w-3.5" />
        Check again
      </button>
    </div>
  );
}

export function AssistantPanel({ assistant, onClose }: { assistant: Assistant; onClose: () => void }) {
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const { status, entries, busy, activity, pending } = assistant;
  const ready = status?.configured && !assistant.statusError;

  // Keep the newest message in view as the conversation grows.
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length, activity, pending]);

  useEffect(() => { if (ready) input.current?.focus(); }, [ready]);

  const submit = (text = draft) => {
    if (!text.trim() || busy) return;
    void assistant.send(text);
    setDraft('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter is a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    // The chat takes the column's height; the set-up notice only needs its own.
    <div className={`panel flex min-h-0 w-[340px] max-w-full flex-col overflow-hidden ${ready ? 'flex-1' : ''}`}>
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3.5">
        <h3 className="panel-heading flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-sky-500" />
          Planning assistant
        </h3>
        <div className="flex items-center gap-0.5">
          {entries.length > 0 && (
            <button
              type="button"
              onClick={assistant.reset}
              className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
              aria-label="Start a new conversation"
              title="New conversation"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition-colors hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/5 dark:hover:text-slate-200"
            aria-label="Close the assistant"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {!status && !assistant.statusError ? (
        <p className="px-4 pb-4 text-xs text-slate-500 dark:text-slate-400">Connecting…</p>
      ) : !ready ? (
        <SetupNotice assistant={assistant} />
      ) : (
        <>
          <div
            ref={log}
            role="log"
            aria-live="polite"
            className="custom-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3 text-[13px] leading-relaxed text-slate-700 dark:text-slate-300"
          >
            {entries.length === 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Ask about this plan, or ask for changes. It reads the same traffic, terrain and
                  zoning models as the rest of the viewer, and every change it makes is listed here.
                </p>
                {SUGGESTIONS.map(s => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => submit(s)}
                    className="rounded-lg border border-slate-900/[0.07] px-3 py-2 text-left text-xs text-slate-600 transition-colors
                               hover:border-sky-400/50 hover:bg-sky-500/5 hover:text-slate-900
                               dark:border-white/[0.08] dark:text-slate-300 dark:hover:text-white"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}

            {entries.map((entry, i) => {
              switch (entry.kind) {
                case 'user':
                  return (
                    <div key={i} className="self-end max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-sky-600 px-3 py-2 text-white">
                      {entry.text}
                    </div>
                  );
                case 'assistant':
                  return <Rich key={i} text={entry.text} />;
                case 'change':
                  return (
                    <div key={i} className="flex items-center gap-1.5 self-start rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      <Check className="h-3 w-3" />
                      {entry.text}
                    </div>
                  );
                case 'error':
                  return (
                    <div key={i} className="flex items-start gap-1.5 text-xs text-rose-600 dark:text-rose-400">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {entry.text}
                    </div>
                  );
              }
            })}

            {activity && !pending && (
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="flex gap-0.5" aria-hidden="true">
                  {[0, 1, 2].map(d => (
                    <span key={d} className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500" style={{ animationDelay: `${d * 150}ms` }} />
                  ))}
                </span>
                {activity}
              </div>
            )}
          </div>

          {pending && (
            <div className="mx-3 mb-2 flex flex-col gap-2 rounded-lg border border-rose-400/40 bg-rose-500/5 p-3" role="alertdialog" aria-label="Confirm change">
              <p className="text-xs font-medium text-slate-800 dark:text-slate-100">{pending.question}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => pending.answer(true)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-rose-500"
                >
                  Remove
                </button>
                <button type="button" onClick={() => pending.answer(false)} className="btn-ghost !py-1.5 text-xs">
                  Keep it
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-slate-900/[0.07] p-3 dark:border-white/[0.08]">
            <div className="flex items-end gap-2 rounded-xl border border-slate-200 bg-white/70 px-3 py-2 transition-colors focus-within:border-sky-400 dark:border-slate-700 dark:bg-slate-800/60">
              <label htmlFor="assistant-input" className="sr-only">Message the planning assistant</label>
              <textarea
                id="assistant-input"
                ref={input}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                placeholder="Ask about this plan…"
                className="max-h-32 min-h-[1.5rem] flex-1 resize-none bg-transparent text-[13px] text-slate-900 placeholder-slate-400 focus:outline-none dark:text-white"
              />
              {busy ? (
                <button
                  type="button"
                  onClick={assistant.stop}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-700 text-white transition-colors hover:bg-slate-600"
                  aria-label="Stop"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => submit()}
                  disabled={!draft.trim()}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-white transition-colors hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Send"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="mt-1.5 text-[10px] text-slate-400 dark:text-slate-500">
              Claude can make mistakes. Removals always ask first.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
