// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { arrowStep } from './useKeyboardCursor';

it('moves the way the arrow points on screen', () => {
  // Looking north, which is -z: east is to the right.
  expect(arrowStep('ArrowUp', [0.2, -0.9])).toEqual([0, -1]);
  expect(arrowStep('ArrowRight', [0.2, -0.9])).toEqual([1, 0]);
  expect(arrowStep('ArrowDown', [0.2, -0.9])).toEqual([0, 1]);
  expect(arrowStep('ArrowLeft', [0.2, -0.9])).toEqual([-1, 0]);
  // Looking east: south is to the right.
  expect(arrowStep('ArrowUp', [1, 0.1])).toEqual([1, 0]);
  expect(arrowStep('ArrowRight', [1, 0.1])).toEqual([0, 1]);
  expect(arrowStep('a', [1, 0])).toBeNull();
});
