/**
 * Which side of the road a place drives on.
 *
 * It was a constant, which is wrong the moment the app can be pointed at
 * anywhere: a plan of Pune and a plan of New York cannot both be right with
 * one answer. It decides several things that have to agree — which half of a
 * carriageway vehicles use, which half a junction's stop bar and lane arrows
 * are painted on, and which kerb a signal stands on — so it is derived once
 * here and threaded through rather than assumed in each of them.
 *
 * Determined from the site's coordinates by bounding box. That is coarse, and
 * deliberately so: the alternative is a country polygon set, which is tens of
 * megabytes to settle a question with two possible answers. The boxes below
 * cover the places that drive on the left; everywhere else drives on the
 * right, which is about two thirds of the world and the safer default for an
 * unrecognised site.
 */

interface Box {
  name: string;
  /** south, west, north, east — degrees. */
  bounds: [number, number, number, number];
}

/*
  Places inside a left-hand box that in fact drive on the right.

  Checked first. A box big enough to hold Japan also holds Korea; one holding
  Zambia and Tanzania also holds the eastern Congo. Rather than shave the boxes
  until they are the wrong shape everywhere, the handful of neighbours they
  swallow are named here.
*/
const RIGHT_HAND_EXCEPTIONS: Box[] = [
  { name: 'Korean peninsula', bounds: [33.0, 124.0, 43.5, 130.0] },
  { name: 'Vietnam, Laos and Cambodia', bounds: [8.0, 102.0, 23.6, 110.0] },
  { name: 'Philippines', bounds: [4.5, 116.0, 21.5, 127.0] },
  { name: 'Central Africa', bounds: [-13.5, 11.5, 5.4, 30.9] },
  { name: 'Timor-Leste', bounds: [-9.6, 124.0, -8.1, 127.4] }
];

/*
  Left-hand traffic, by region.

  Boxes are generous and may overlap neighbours that drive on the right; where
  that matters the neighbour is listed above and wins. They are not borders and
  should not be read as any statement about one.

  A site within a hundred kilometres or so of a frontier between a left-driving
  and a right-driving country may well come out wrong. That is the accuracy a
  box model buys; the alternative is a country polygon set, tens of megabytes
  to settle a question with two possible answers.
*/
const LEFT_HAND: Box[] = [
  { name: 'Great Britain and Ireland', bounds: [49.8, -11.0, 61.0, 2.1] },
  { name: 'Cyprus', bounds: [34.5, 32.2, 35.8, 34.7] },
  { name: 'Malta', bounds: [35.7, 14.1, 36.1, 14.6] },

  { name: 'India, Pakistan, Nepal, Bhutan, Bangladesh', bounds: [5.0, 60.8, 37.1, 92.7] },
  { name: 'Sri Lanka', bounds: [5.8, 79.5, 10.0, 82.0] },
  { name: 'Maldives', bounds: [-1.0, 72.5, 7.2, 73.8] },

  { name: 'Japan', bounds: [24.0, 122.9, 45.6, 146.0] },
  { name: 'Thailand', bounds: [5.6, 97.3, 20.5, 105.7] },
  { name: 'Malaysia, Singapore, Brunei, Indonesia', bounds: [-11.1, 95.0, 7.4, 141.1] },
  { name: 'Hong Kong and Macau', bounds: [22.1, 113.5, 22.6, 114.5] },

  { name: 'Australia', bounds: [-44.0, 112.9, -10.0, 154.0] },
  { name: 'New Zealand', bounds: [-47.5, 166.4, -34.0, 178.6] },
  { name: 'Papua New Guinea', bounds: [-11.7, 140.8, -1.3, 155.9] },
  { name: 'Fiji', bounds: [-19.2, 176.9, -16.1, 180.0] },

  { name: 'Southern and eastern Africa', bounds: [-35.0, 11.6, 5.5, 41.9] },
  { name: 'Kenya and Uganda', bounds: [-4.7, 29.5, 5.1, 41.9] },
  { name: 'Mauritius and Seychelles', bounds: [-20.6, 55.2, -3.7, 63.6] },

  { name: 'Guyana and Suriname', bounds: [1.1, -61.4, 8.6, -53.9] },
  { name: 'Jamaica', bounds: [17.6, -78.4, 18.6, -76.1] },
  { name: 'Eastern Caribbean', bounds: [10.0, -64.0, 26.9, -59.4] }
];

export type DriveOn = 'left' | 'right';

const inside = (box: Box, latitude: number, longitude: number): boolean => {
  const [south, west, north, east] = box.bounds;
  return latitude >= south && latitude <= north &&
    longitude >= west && longitude <= east;
};

/** Which side traffic keeps to at this point on the Earth. */
export function driveSideAt(latitude: number, longitude: number): DriveOn {
  // Exceptions first: a neighbour swallowed by a generous box wins over it.
  for (const box of RIGHT_HAND_EXCEPTIONS) {
    if (inside(box, latitude, longitude)) return 'right';
  }
  for (const box of LEFT_HAND) {
    if (inside(box, latitude, longitude)) return 'left';
  }
  return 'right';
}

/** The place whose rule applies, for reporting it to the user. */
export function driveSideRegion(latitude: number, longitude: number): string | null {
  for (const box of RIGHT_HAND_EXCEPTIONS) {
    if (inside(box, latitude, longitude)) return null;
  }
  for (const box of LEFT_HAND) {
    if (inside(box, latitude, longitude)) return box.name;
  }
  return null;
}

/**
 * Lateral sign for a vehicle, relative to its own direction of travel.
 *
 * Applied to the normal (-z, x) of the tangent. North is -z here, so that is
 * the *right* of the way it is going: heading east it points south. It was
 * taken for the left, and every country drove on the wrong side.
 */
export function drivingSide(side: DriveOn): 1 | -1 {
  return side === 'left' ? -1 : 1;
}

/**
 * Which half of a junction arm the traffic coming *in* occupies.
 *
 * The opposite of the driving side: an arm's bearing points away from the
 * junction, so approaching traffic is travelling the other way and its near
 * side is the far side of the arm's own axis.
 */
export function approachSide(side: DriveOn): 1 | -1 {
  return side === 'left' ? 1 : -1;
}
