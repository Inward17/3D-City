import { CityData, Location, ZoneType } from '../types/city';
import { gridStreets } from '../utils/streets';

/**
 * The planning demo: a small grid city, the way Manhattan is laid out.
 *
 * Four avenues by four streets, 160 m by 140 m between centre-lines, drawn
 * first. Buildings then stand on the plots of the nine blocks (see plots.ts), at
 * the building line and facing the street. About a third of the plots are left
 * empty, to build on. Every junction is a full crossroads.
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
    ['gov1', 'City Hall', 'Building', 17, -38, 'The central administrative building of the city.', 14, [27, 34]],
    ['gov2', 'Police Headquarters', 'Building', -54, 17, 'Main police station serving the city.', 8, [22, 23]],
    ['gov3', 'City Museum', 'Museum', 18, 45, 'The history of the city, from its first street.', 7, [27, 28]],
    ['gov4', 'Courthouse', 'Building', 52, 49, 'City and district courts.', 7, [27, 20]],
    ['gov5', 'City Archive', 'Library', -52, -45, 'Deeds, maps and records of the city.', 5, [27, 20]],
    ['gov6', 'Treasury', 'Building', 52, -45, 'The city’s finance department.', 9, [27, 20]],
    ['gov7', 'Planning Office', 'Building', -17, 47, 'Where plans are lodged and argued over.', 7, [27, 24]],
    ['gov8', 'Post Office', 'Building', 55, -13, 'Counters below, sorting above.', 3, [20, 23]]
  ]),
  // South-east.
  ...sector('healthcare', '#f87171', [
    ['health1', 'Central Hospital', 'Hospital', 145, 100, 'Major medical facility with emergency and specialist care.', 9, [28, 38]],
    ['health2', 'Medical Center', 'Hospital', 180, 97, 'Modern healthcare facility with outpatient services.', 6, [28, 32]],
    ['health3', 'Doctors Row', 'Building', 109, 189, 'Consulting rooms and a pharmacy.', 6, [28, 20]],
    ['health4', 'Nurses House', 'Building', 215, 189, 'Offices and training rooms for hospital staff.', 9, [28, 20]],
    ['health5', 'Hospital Pharmacy', 'Shop', 109, 90, 'Open day and night.', 3, [28, 18]],
    ['health6', 'Rehabilitation Centre', 'Hospital', 145, 184, 'Physiotherapy and recovery.', 4, [27, 30]],
    ['health7', 'Blood Bank', 'Building', 219, 156, 'Donations and storage.', 3, [20, 23]]
  ]),
  // South-west.
  ...sector('education', '#fb923c', [
    ['edu1', 'Public Library', 'Library', -107, 124, 'Main library with extensive collection and study areas.', 7, [24, 23]],
    ['edu2', 'High School', 'School', -180, 98, 'Public high school with modern facilities.', 4, [27, 34]],
    ['edu3', 'City College', 'School', -107, 156, 'Evening and vocational courses.', 6, [24, 23]],
    ['edu4', 'Student Union', 'Building', -215, 189, 'Offices, halls and a theatre.', 5, [28, 20]],
    ['edu5', 'Campus Bookshop', 'Shop', -109, 90, 'Textbooks and stationery.', 3, [28, 18]],
    ['edu6', 'Science Block', 'School', -144, 184, 'Laboratories shared by the schools.', 4, [28, 30]],
    ['edu7', 'Nursery School', 'School', -144, 92, 'For the youngest.', 2, [26, 22]]
  ]),
  // North-east.
  ...sector('commercial', '#60a5fa', [
    ['com1', 'Shopping Mall', 'Shop', 145, -104, 'Large retail complex with diverse stores.', 5, [28, 38]],
    ['com2', 'Office Tower', 'Building', 215, -95, 'Modern office building housing various businesses.', 26, [27, 21]],
    ['com3', 'Exchange Building', 'Building', 109, -189, 'Trading floors and offices.', 20, [27, 20]],
    ['com4', 'Avenue Grill', 'Restaurant', 144, -189, 'Lunch for the offices, dinner for the hotels.', 2, [26, 20]],
    ['com5', 'Corner Cafe', 'Cafe', 215, -190, 'Coffee from six in the morning.', 2, [26, 18]],
    ['com6', 'Harbour Tower', 'Building', 54, 124, 'Offices above a row of shops.', 18, [23, 23]],
    ['com7', 'Market Hall', 'Shop', -53, 124, 'Fresh food and a food court.', 3, [24, 24]],
    ['com8', 'Merchant House', 'Building', 106, -157, 'Offices over a banking hall.', 14, [22, 23]],
    ['com9', 'Bank Chambers', 'Building', 106, -126, 'Lawyers and accountants.', 11, [22, 23]],
    ['com10', 'Trinity Building', 'Building', 180, -97, 'Offices around a tall lobby.', 17, [27, 24]],
    ['com11', 'Avenue Stores', 'Shop', 109, -95, 'A department store on the corner.', 4, [28, 20]],
    ['com12', 'Eastgate Offices', 'Building', 218, -157, 'Small offices, let by the floor.', 9, [22, 23]],
    ['com13', 'Printers Row', 'Building', -17, 93, 'Studios and workshops.', 7, [27, 24]],
    ['com14', 'Union House', 'Building', 17, 92, 'Offices facing the courthouse.', 12, [27, 22]],
    ['com15', 'Tailors Corner', 'Shop', -52, 90, 'Shops with workrooms above.', 3, [27, 18]]
  ]),
  // North-west, and along the foot of the city.
  ...sector('residential', '#8b5cf6', [
    ['res1', 'Apartment Complex', 'Building', -108, -95, 'Modern residential complex with amenities.', 14, [28, 20]],
    ['res2', 'Grand Hotel', 'Hotel', -215, -95, 'Upscale hotel and serviced apartments.', 16, [28, 20]],
    ['res3', 'Avenue Flats', 'Building', -105, -157, 'Flats over a quiet courtyard.', 9, [20, 22]],
    ['res4', 'Park View', 'Building', -144, -188, 'Flats facing the park.', 11, [26, 22]],
    ['res5', 'Linden House', 'Building', -219, -157, 'Family flats.', 7, [20, 22]],
    ['res6', 'Westside One', 'Building', -218, 17, 'Flats close to the schools.', 10, [22, 22]],
    ['res7', 'Westside Two', 'Building', -105, 17, 'Flats close to City Hall.', 12, [20, 22]],
    ['res8', 'Westside Three', 'Building', -144, -45, 'Flats on 2nd Street.', 8, [27, 20]],
    ['res9', 'Southgate', 'Building', 18, 188, 'Flats on 4th Street.', 13, [27, 22]],
    ['res10', 'Rosewood Court', 'Building', -180, -188, 'Flats on 1st Street.', 8, [27, 22]],
    ['res11', 'Corner Grocer', 'Shop', -109, -190, 'Groceries, with a flat above.', 3, [28, 18]],
    ['res12', 'Linden Row', 'Building', -179, -95, 'Flats on 2nd Street.', 6, [27, 20]],
    ['res13', 'Cedar House', 'Building', -215, -45, 'Family flats.', 6, [27, 20]],
    ['res14', 'Avenue Pharmacy', 'Shop', -108, 50, 'A chemist on the corner.', 3, [28, 18]],
    ['res15', 'Juniper Court', 'Building', -179, 48, 'Flats on 3rd Street.', 9, [27, 22]],
    ['res16', 'Maple House', 'Building', -109, -45, 'Flats over a ground-floor practice.', 7, [28, 20]],
    ['res17', 'Southgate East', 'Building', 52, 189, 'Flats at the foot of 3rd Avenue.', 8, [27, 20]]
  ]),
  ...sector('green', '#4ade80', [
    ['green1', 'Central Park', 'Park', 0, -140, 'Large urban park with recreational facilities.', undefined, [80, 80]]
  ]),
  // East side.
  ...sector('transportation', '#64748b', [
    ['trans1', 'Central Station', 'Building', 180, 38, 'Main transportation hub connecting the city.', 5, [28, 42]],
    ['trans2', 'Bus Terminal', 'Building', 108, 17, 'Central bus station serving the city.', 3, [25, 24]],
    ['trans3', 'Transit House', 'Building', 109, -45, 'Operations centre for the city’s buses and trains.', 10, [27, 20]],
    ['trans4', 'Station Hotel', 'Hotel', 218, -13, 'Rooms across from the platforms.', 12, [22, 23]],
    ['trans5', 'Freight Office', 'Building', 215, 49, 'Parcels and freight.', 5, [27, 20]],
    ['trans6', 'Platform Cafe', 'Cafe', 215, -46, 'Coffee for the early train.', 2, [27, 18]],
    ['trans7', 'Signal House', 'Building', 144, -44, 'Control room for the lines.', 6, [27, 22]]
  ])
];

export const cityPlanningData: CityData = { locations, roads };
