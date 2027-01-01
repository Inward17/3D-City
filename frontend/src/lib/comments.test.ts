// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { Comment, forgetComments, readComments, writeComments } from './comments';

const note: Comment = { id: '1', author: 'You', content: 'Hi', timestamp: '2026-01-01T00:00:00.000Z', type: 'note' };

it('keeps comments apart by project, and still reads the old ones', () => {
  localStorage.setItem('comments-b1', JSON.stringify([note, { id: 2 }, null]));
  expect(readComments('p', 'b1')).toEqual([note]);
  writeComments('p', 'b1', []);
  writeComments('q', 'b1', [note]);
  expect(readComments('p', 'b1')).toEqual([]);
  forgetComments('q');
  expect(Object.keys(localStorage).sort()).toEqual(['comments-b1', 'comments-p-b1']);
  localStorage.setItem('comments-p-b2', 'not json');
  expect(readComments('p', 'b2')).toEqual([]);
});
