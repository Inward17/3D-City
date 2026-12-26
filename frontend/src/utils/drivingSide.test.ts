import { describe, it, expect } from 'vitest';
import {
  driveSideAt, driveSideRegion, drivingSide, approachSide
} from './drivingSide';

/*
  Which side of the road a place drives on.

  It was a constant, which is wrong the moment the app can be pointed anywhere:
  a plan of Pune and a plan of New York cannot both be right with one answer.
*/

const PLACES = {
  pune: [18.52, 73.86],
  delhi: [28.61, 77.21],
  london: [51.51, -0.13],
  dublin: [53.35, -6.26],
  tokyo: [35.68, 139.69],
  sydney: [-33.87, 151.21],
  auckland: [-36.85, 174.76],
  nairobi: [-1.29, 36.82],
  johannesburg: [-26.20, 28.05],
  singapore: [1.35, 103.82],
  bangkok: [13.76, 100.50],

  newYork: [40.71, -74.01],
  losAngeles: [34.05, -118.24],
  paris: [48.86, 2.35],
  berlin: [52.52, 13.40],
  madrid: [40.42, -3.70],
  saoPaulo: [-23.55, -46.63],
  beijing: [39.90, 116.41],
  seoul: [37.57, 126.98],
  cairo: [30.04, 31.24],
  moscow: [55.76, 37.62],
  toronto: [43.65, -79.38],
  mexicoCity: [19.43, -99.13]
} as const;

const LEFT: Array<keyof typeof PLACES> = [
  'pune', 'delhi', 'london', 'dublin', 'tokyo', 'sydney',
  'auckland', 'nairobi', 'johannesburg', 'singapore', 'bangkok'
];

const RIGHT: Array<keyof typeof PLACES> = [
  'newYork', 'losAngeles', 'paris', 'berlin', 'madrid', 'saoPaulo',
  'beijing', 'seoul', 'cairo', 'moscow', 'toronto', 'mexicoCity'
];

describe('driveSideAt', () => {
  it.each(LEFT)('%s drives on the left', place => {
    const [lat, lng] = PLACES[place];
    expect(driveSideAt(lat, lng)).toBe('left');
  });

  it.each(RIGHT)('%s drives on the right', place => {
    const [lat, lng] = PLACES[place];
    expect(driveSideAt(lat, lng)).toBe('right');
  });

  it('answers for anywhere, including the middle of an ocean', () => {
    /*
      Determined by bounding box, which is coarse on purpose — the alternative
      is a country polygon set, tens of megabytes to settle a question with two
      answers. Right is the safer default: about two thirds of the world.
    */
    expect(driveSideAt(0, -140)).toBe('right');
    expect(driveSideAt(-70, 0)).toBe('right');
    expect(driveSideAt(85, 100)).toBe('right');
  });

  it('names the rule it applied, where there is one', () => {
    expect(driveSideRegion(...PLACES.pune)).toMatch(/India/);
    expect(driveSideRegion(...PLACES.newYork)).toBeNull();
  });
});

describe('the two signs the rest of the app uses', () => {
  it('puts a vehicle on the side its country drives on', () => {
    // Heading east with north at -z, the left of the road is its north half.
    const across = (side: 'left' | 'right') => {
      const tangent = { x: 1, z: 0 };
      return tangent.x * drivingSide(side);
    };
    expect(across('left')).toBeLessThan(0);
    expect(across('right')).toBeGreaterThan(0);
  });

  it('paints the approach opposite the driving side', () => {
    /*
      An arm's bearing points away from the junction, so traffic coming in is
      travelling the other way: its near side is the far side of the arm's own
      axis. Getting this backwards puts the stop bar and arrows on one half of
      the road and the traffic obeying them on the other.
    */
    for (const side of ['left', 'right'] as const) {
      expect(approachSide(side)).toBe(-drivingSide(side));
    }
  });

  it('changes with the site, which is the entire point', () => {
    const pune = driveSideAt(...PLACES.pune);
    const newYork = driveSideAt(...PLACES.newYork);

    expect(drivingSide(pune)).not.toBe(drivingSide(newYork));
    expect(approachSide(pune)).not.toBe(approachSide(newYork));
  });
});
