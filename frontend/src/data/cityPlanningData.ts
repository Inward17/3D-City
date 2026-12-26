import { CityData, Location, ZoneType } from '../types/city';
import { gridStreets } from '../utils/streets';

/**
 * The planning demo: a small grid city, the way Manhattan is laid out.
 *
 * Four avenues by four streets, 160 m by 140 m between centre-lines, drawn
 * first. Buildings then stand on the nine blocks and along the outside, a few
 * metres behind the footway. Every junction is a full crossroads.
 */
const roads = gridStreets(
  [
    { name: '1st Avenue', at: -240, type: 'secondary' },
    { name: '2nd Avenue', at: -80, type: 'main' },
    { name: '3rd Avenue', at: 80, type: 'main' },
    { name: '4th Avenue', at: 240, type: 'secondary' }
  ],
  [
    { name: '1st Street', at: -210, type: 'secondary' },
    { name: '2nd Street', at: -70, type: 'main' },
    { name: '3rd Street', at: 70, type: 'secondary' },
    { name: '4th Street', at: 210, type: 'secondary' }
  ]
);

type Entry = [id: string, name: string, type: Location['type'], x: number, z: number, description: string, floors?: number, size?: [number, number]];

const COLOURS: Partial<Record<Location['type'], string>> = {
  Hospital: '#ef4444', Library: '#84cc16', School: '#fb923c', Museum: '#f59e0b',
  Shop: '#a78bfa', Restaurant: '#f472b6', Cafe: '#fbbf24', Hotel: '#06b6d4', Park: '#4ade80'
};

/** Ordinary buildings of a sector, all one colour unless their type has its own. */
const sector = (zone: ZoneType, colour: string, entries: Entry[]): Location[] =>
  entries.map(([id, name, type, x, z, description, floors, size]) => ({
    id, name, type, position: [x, 0, z], description, zone,
    color: COLOURS[type] ?? colour,
    ...(floors || size ? { design: { floors, ...(size ? { width: size[0], depth: size[1] } : {}) } } : {})
  }));

const locations: Location[] = [
  // The middle block, between 2nd and 3rd Avenue.
  ...sector('government', '#3b82f6', [
    ['gov1', 'City Hall', 'Building', 0, -30, 'The central administrative building of the city.', 14, [36, 28]],
    ['gov2', 'Police Headquarters', 'Building', -45, 32, 'Main police station serving the city.', 8, [28, 24]],
    ['gov3', 'City Museum', 'Museum', 0, 34, 'The history of the city, from its first street.'],
    ['gov4', 'Courthouse', 'Building', 45, 32, 'City and district courts.', 7, [28, 24]]
  ]),
  // South-east.
  ...sector('healthcare', '#f87171', [
    ['health1', 'Central Hospital', 'Hospital', 120, 112, 'Major medical facility with emergency and specialist care.', 9],
    ['health2', 'Medical Center', 'Hospital', 200, 112, 'Modern healthcare facility with outpatient services.', 6],
    ['health3', 'Doctors Row', 'Building', 120, 172, 'Consulting rooms and a pharmacy.', 6],
    ['health4', 'Nurses House', 'Building', 200, 172, 'Offices and training rooms for hospital staff.', 9]
  ]),
  // South-west.
  ...sector('education', '#fb923c', [
    ['edu1', 'Public Library', 'Library', -120, 110, 'Main library with extensive collection and study areas.'],
    ['edu2', 'High School', 'School', -200, 112, 'Public high school with modern facilities.', 4],
    ['edu3', 'City College', 'School', -120, 170, 'Evening and vocational courses.', 6],
    ['edu4', 'Student Union', 'Building', -200, 172, 'Offices, halls and a theatre.', 5]
  ]),
  // North-east.
  ...sector('commercial', '#60a5fa', [
    ['com1', 'Shopping Mall', 'Shop', 120, -110, 'Large retail complex with diverse stores.', 5, [32, 28]],
    ['com2', 'Office Tower', 'Building', 200, -110, 'Modern office building housing various businesses.', 26],
    ['com3', 'Exchange Building', 'Building', 120, -174, 'Trading floors and offices.', 20],
    ['com4', 'Avenue Grill', 'Restaurant', 160, -174, 'Lunch for the offices, dinner for the hotels.', 2],
    ['com5', 'Corner Cafe', 'Cafe', 202, -174, 'Coffee from six in the morning.', 2],
    ['com6', 'Harbour Tower', 'Building', 40, 112, 'Offices above a row of shops.', 18],
    ['com7', 'Market Hall', 'Shop', -40, 112, 'Fresh food and a food court.', 3, [30, 24]]
  ]),
  // North-west, and along the foot of the city.
  ...sector('residential', '#8b5cf6', [
    ['res1', 'Apartment Complex', 'Building', -120, -110, 'Modern residential complex with amenities.', 14],
    ['res2', 'Grand Hotel', 'Hotel', -200, -110, 'Upscale hotel and serviced apartments.', 16],
    ['res3', 'Avenue Flats', 'Building', -120, -172, 'Flats over a quiet courtyard.', 9],
    ['res4', 'Park View', 'Building', -160, -172, 'Flats facing the park.', 11],
    ['res5', 'Linden House', 'Building', -200, -172, 'Family flats.', 7],
    ['res6', 'Westside One', 'Building', -200, 30, 'Flats close to the schools.', 10],
    ['res7', 'Westside Two', 'Building', -120, 30, 'Flats close to City Hall.', 12],
    ['res8', 'Westside Three', 'Building', -160, -34, 'Flats on 2nd Street.', 8],
    ['res9', 'Southgate', 'Building', 0, 172, 'Flats on 4th Street.', 13]
  ]),
  ...sector('green', '#4ade80', [
    ['green1', 'Central Park', 'Park', 0, -140, 'Large urban park with recreational facilities.', undefined, [80, 80]]
  ]),
  // East side.
  ...sector('transportation', '#64748b', [
    ['trans1', 'Central Station', 'Building', 200, 0, 'Main transportation hub connecting the city.', 5, [36, 50]],
    ['trans2', 'Bus Terminal', 'Building', 120, 30, 'Central bus station serving the city.', 3, [30, 30]],
    ['trans3', 'Transit House', 'Building', 120, -32, 'Operations centre for the city’s buses and trains.', 10]
  ])
];

export const cityPlanningData: CityData = { locations, roads };
