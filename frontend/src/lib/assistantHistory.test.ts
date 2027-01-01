import { expect, it } from 'vitest';
import { afterCut, inBounds } from './assistantHistory';
import type { Message } from './assistantApi';

it('answers every call in a reply that was cut short', () => {
  expect(afterCut([{ type: 'text', text: 'Hm' }])).toEqual([]);
  const [{ content }] = afterCut([{ type: 'tool_use', id: 'a', name: 'x', input: {} }]);
  expect(content).toMatchObject([{ type: 'tool_result', tool_use_id: 'a', is_error: true }]);
});

it('cuts a long conversation only where the person spoke', () => {
  const turn = (n: number): Message[] => [
    { role: 'user', content: `question ${n}` },
    { role: 'assistant', content: [{ type: 'tool_use', id: `t${n}`, name: 'x', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(500) }] },
    { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
  ];
  const history = [...turn(1), ...turn(2), ...turn(3)];
  expect(inBounds(history)).toBe(history);
  expect(inBounds(history, 1_700)).toEqual([...turn(2), ...turn(3)]);
  expect(inBounds(history, 100)).toEqual([]);
});
