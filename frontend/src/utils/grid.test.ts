import { expect, it } from 'vitest';
import { boxOf, boxesNear, Grid, toBox } from './grid';

it('finds everything near a place, once each, in the order it was filed', () => {
  const grid = new Grid<string>(10);
  grid.add('long', -55, 0, 55, 3);
  grid.add('far', 400, 400);
  grid.add('west', -12, -1);
  expect(grid.near(-20, -5, 20, 5)).toEqual(['long', 'west']);
  expect(grid.around(400, 400, 1)).toEqual(['far']);
  expect(grid.around(0, 100, 20)).toEqual([]);
});

it('measures boxes', () => {
  const box = boxOf([[0, 10], [20, 0]]);
  expect(toBox(box, 10, 5)).toBe(0);
  expect(toBox(box, 23, 14)).toBe(5);
  expect(boxesNear(box, boxOf([[25, 0], [30, 5]]), 4)).toBe(false);
  expect(boxesNear(box, boxOf([[25, 0], [30, 5]]), 6)).toBe(true);
});
