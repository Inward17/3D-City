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
  until they are the wrong shape everywhere, the neighbours they swallow are
  named here, in as many boxes as it takes to leave the cities on the other
  side of the line alone.
*/
const RIGHT_HAND_EXCEPTIONS: Box[] = [
  { name: 'Northern France', bounds: [49.8, 0.2, 50.7, 2.1] },
  { name: 'Calais', bounds: [50.7, 1.5, 51.05, 2.1] },

  { name: 'Afghanistan, west', bounds: [31.0, 60.8, 38.5, 66.3] },
  { name: 'Afghanistan, middle', bounds: [32.0, 66.3, 38.5, 69.3] },
  { name: 'Afghanistan, east', bounds: [34.1, 69.3, 38.5, 71.0] },
  { name: 'Nimruz', bounds: [30.3, 60.8, 31.0, 62.5] },
  { name: 'Khost', bounds: [33.2, 69.3, 34.1, 70.0] },
  { name: 'Tibet, east', bounds: [28.3, 86.2, 37.1, 92.7] },
  { name: 'Tibet, middle', bounds: [30.5, 81.2, 37.1, 86.2] },
  { name: 'Tibet, west', bounds: [32.0, 79.6, 37.1, 81.2] },

  { name: 'Korea, south', bounds: [33.0, 122.9, 34.8, 128.2] },
  { name: 'Korea and Liaoning', bounds: [34.8, 122.9, 43.5, 130.8] },
  { name: 'Manchuria and Primorye', bounds: [42.3, 122.9, 45.6, 139.0] },

  { name: 'Myanmar, south', bounds: [10.4, 97.3, 14.5, 98.9] },
  { name: 'Myanmar, Mon', bounds: [14.5, 97.3, 17.6, 98.1] },
  { name: 'Vientiane', bounds: [17.93, 102.3, 18.45, 103.0] },
  { name: 'Laos and Vietnam, north', bounds: [18.45, 101.3, 23.6, 110.0] },
  { name: 'Laos and Vietnam, middle', bounds: [14.3, 105.5, 18.45, 110.0] },
  { name: 'Cambodia', bounds: [9.5, 102.55, 14.3, 110.0] },
  { name: 'Ca Mau', bounds: [8.3, 104.4, 9.5, 107.0] },
  // The Mekong is the border, with a town on each bank.
  { name: 'Savannakhet', bounds: [16.2, 104.74, 17.0, 105.5] },
  { name: 'Thakhek', bounds: [17.0, 104.79, 18.45, 105.5] },
  { name: 'Philippines, south', bounds: [4.5, 119.35, 7.5, 127.0] },
  { name: 'Timor-Leste', bounds: [-9.6, 124.0, -8.1, 127.4] },

  { name: 'Congo basin', bounds: [-11.0, 11.5, 5.5, 29.3] },
  { name: 'Katanga', bounds: [-11.95, 25.3, -11.0, 28.35] },
  { name: 'Angola', bounds: [-17.3, 11.5, -4.4, 21.9] },
  { name: 'Ituri', bounds: [1.3, 29.3, 5.5, 30.6] },
  { name: 'Rwanda', bounds: [-2.85, 28.9, -1.35, 30.85] },
  { name: 'Burundi', bounds: [-4.45, 28.9, -2.3, 30.6] },
  { name: 'South Sudan', bounds: [3.9, 29.3, 5.6, 34.0] },
  { name: 'Ethiopia, south', bounds: [4.5, 36.0, 5.6, 41.9] },

  { name: 'Roraima', bounds: [1.1, -61.4, 5.0, -59.95] },
  { name: 'Venezuela, east', bounds: [10.0, -64.0, 11.2, -61.95] },
  { name: 'Guadeloupe', bounds: [15.8, -61.85, 16.55, -60.95] },
  { name: 'Martinique', bounds: [14.35, -61.3, 14.95, -60.75] },
  { name: 'Saint Martin', bounds: [17.85, -63.2, 18.13, -62.75] }
];

/*
  Left-hand traffic, by region.

  Boxes are generous and may overlap neighbours that drive on the right; where
  that matters the neighbour is listed above and wins. They are not borders and
  should not be read as any statement about one.

  A site close to a frontier between a left-driving and a right-driving country
  may well come out wrong. That is the accuracy a box model buys.
*/
const LEFT_HAND: Box[] = [
  { name: 'Great Britain and Ireland', bounds: [49.8, -11.0, 61.0, 2.1] },
  { name: 'Channel Islands', bounds: [49.1, -2.75, 49.75, -1.95] },
  { name: 'Cyprus', bounds: [34.5, 32.2, 35.8, 34.7] },
  { name: 'Malta', bounds: [35.7, 14.1, 36.1, 14.6] },

  { name: 'India, Pakistan, Nepal, Bhutan, Bangladesh', bounds: [5.0, 61.0, 37.1, 92.7] },
  { name: 'North-east India', bounds: [23.8, 92.7, 28.5, 94.5] },
  { name: 'Mizoram', bounds: [21.9, 92.7, 23.8, 93.45] },
  { name: 'Andaman and Nicobar Islands', bounds: [6.5, 92.2, 14.0, 94.0] },
  { name: 'Upper Assam', bounds: [26.6, 94.5, 28.6, 96.5] },
  { name: 'Sri Lanka', bounds: [5.8, 79.5, 10.0, 82.0] },
  { name: 'Maldives', bounds: [-1.0, 72.5, 7.2, 73.8] },

  { name: 'Japan', bounds: [24.0, 122.9, 45.6, 146.0] },
  { name: 'Thailand', bounds: [5.6, 97.3, 20.5, 105.7] },
  { name: 'Malaysia, Singapore, Brunei, Indonesia', bounds: [-11.1, 95.0, 7.4, 141.1] },
  { name: 'Hong Kong and Macau', bounds: [22.1, 113.5, 22.52, 114.45] },

  { name: 'Australia', bounds: [-44.0, 112.9, -10.0, 154.0] },
  { name: 'New Zealand', bounds: [-47.5, 166.4, -34.0, 178.6] },
  { name: 'Papua New Guinea', bounds: [-11.7, 140.8, -1.3, 155.9] },
  { name: 'Solomon Islands', bounds: [-12.0, 155.9, -6.5, 163.0] },
  { name: 'Fiji', bounds: [-19.2, 176.9, -16.1, 180.0] },
  { name: 'Samoa', bounds: [-14.1, -172.9, -13.4, -171.4] },
  { name: 'Tonga', bounds: [-21.5, -175.4, -18.5, -173.9] },

  { name: 'Southern and eastern Africa', bounds: [-35.0, 11.6, 5.5, 41.9] },
  { name: 'Mauritius and Seychelles', bounds: [-20.6, 55.2, -3.7, 63.6] },

  { name: 'Guyana and Suriname', bounds: [1.1, -61.4, 8.6, -53.9] },
  { name: 'Jamaica', bounds: [17.6, -78.4, 18.6, -76.1] },
  { name: 'Cayman Islands', bounds: [19.2, -81.5, 19.8, -79.7] },
  { name: 'Bahamas', bounds: [23.0, -79.4, 27.4, -72.7] },
  { name: 'Southern Bahamas, Turks and Caicos', bounds: [20.8, -74.4, 23.0, -71.0] },
  { name: 'Virgin Islands', bounds: [17.6, -65.1, 18.8, -64.0] },
  { name: 'Eastern Caribbean', bounds: [10.0, -64.0, 18.8, -59.4] },
  { name: 'Bermuda', bounds: [32.2, -64.95, 32.45, -64.6] }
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
