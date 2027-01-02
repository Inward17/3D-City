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
  mexicoCity: [19.43, -99.13],

  aizawl: [23.73, 92.72], portBlair: [11.67, 92.73], agartala: [23.83, 91.28], mukdahan: [16.54, 104.72], nakhonPhanom: [17.41, 104.78],
  caMau: [9.18, 105.15], savannakhet: [16.56, 104.75], thakhek: [17.41, 104.83], zaranj: [30.96, 61.86], sittwe: [20.15, 92.9],

  // Close to a line between the two, or inside a neighbour's box.
  quetta: [30.18, 66.98], peshawar: [34.01, 71.52], lahore: [31.55, 74.35], kathmandu: [27.72, 85.32],
  leh: [34.15, 77.58], gangtok: [27.33, 88.61], imphal: [24.82, 93.94], dibrugarh: [27.47, 94.91],
  khonKaen: [16.43, 102.83], ubon: [15.24, 104.85], udonThani: [17.41, 102.79], chiangRai: [19.91, 99.84], trat: [12.24, 102.51],
  fukuoka: [33.59, 130.4], sapporo: [43.06, 141.35], kotaKinabalu: [5.98, 116.07], hongKong: [22.28, 114.16],
  kampala: [0.35, 32.58], mbarara: [-0.6, 30.65], gulu: [2.77, 32.3], kitwe: [-12.8, 28.2], kigoma: [-4.88, 29.63], windhoek: [-22.56, 17.08],
  nassau: [25.05, -77.35], bridgetown: [13.1, -59.62], portOfSpain: [10.65, -61.5], georgetown: [6.8, -58.16], dover: [51.13, 1.31],
  kabul: [34.53, 69.17], kandahar: [31.61, 65.71], lhasa: [29.65, 91.1], yangon: [16.84, 96.17],
  hanoi: [21.03, 105.85], hoChiMinh: [10.82, 106.63], phnomPenh: [11.56, 104.92], siemReap: [13.36, 103.86], vientiane: [17.97, 102.61],
  busan: [35.18, 129.08], vladivostok: [43.12, 131.89], shenyang: [41.8, 123.43], changchun: [43.88, 125.32], shenzhen: [22.55, 114.06], manila: [14.6, 120.98], davao: [7.07, 125.61],
  juba: [4.85, 31.6], luanda: [-8.84, 13.23], lubango: [-14.92, 13.5], kinshasa: [-4.32, 15.31], lubumbashi: [-11.66, 27.48], kigali: [-1.94, 30.06], addisAbaba: [9.03, 38.74],
  miami: [25.76, -80.19], havana: [23.11, -82.37], fortDeFrance: [14.6, -61.07], boaVista: [2.82, -60.67], calais: [50.95, 1.86]
} as const;

const LEFT: Array<keyof typeof PLACES> = [
  'pune', 'delhi', 'london', 'dublin', 'tokyo', 'sydney',
  'auckland', 'nairobi', 'johannesburg', 'singapore', 'bangkok',
  'aizawl', 'portBlair', 'agartala', 'mukdahan', 'nakhonPhanom',
  'quetta', 'peshawar', 'lahore', 'kathmandu', 'leh', 'gangtok', 'imphal', 'dibrugarh',
  'khonKaen', 'ubon', 'udonThani', 'chiangRai', 'trat', 'fukuoka', 'sapporo', 'kotaKinabalu', 'hongKong',
  'kampala', 'mbarara', 'gulu', 'kitwe', 'kigoma', 'windhoek', 'nassau', 'bridgetown', 'portOfSpain', 'georgetown', 'dover'
];

const RIGHT: Array<keyof typeof PLACES> = [
  'newYork', 'losAngeles', 'paris', 'berlin', 'madrid', 'saoPaulo',
  'beijing', 'seoul', 'cairo', 'moscow', 'toronto', 'mexicoCity',
  'caMau', 'savannakhet', 'thakhek', 'zaranj', 'sittwe',
  'kabul', 'kandahar', 'lhasa', 'yangon', 'hanoi', 'hoChiMinh', 'phnomPenh', 'siemReap', 'vientiane',
  'busan', 'vladivostok', 'shenyang', 'changchun', 'shenzhen', 'manila', 'davao',
  'juba', 'luanda', 'lubango', 'kinshasa', 'lubumbashi', 'kigali', 'addisAbaba',
  'miami', 'havana', 'fortDeFrance', 'boaVista', 'calais'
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
