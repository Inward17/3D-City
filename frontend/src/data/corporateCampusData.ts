import { CityData, Location } from '../types/city';
import { gridStreets } from '../utils/streets';

/**
 * The campus demo: three drives by three, with a wide central pair and quieter
 * ones round the edge, so service traffic can keep out of the middle.
 */
const roads = gridStreets(
  [
    { name: 'West Drive', at: -160, type: 'secondary' },
    { name: 'Central Avenue', at: 0, type: 'main' },
    { name: 'East Drive', at: 160, type: 'secondary' }
  ],
  [
    { name: 'North Road', at: -140, type: 'secondary' },
    { name: 'Campus Way', at: 0, type: 'main' },
    { name: 'South Road', at: 140, type: 'secondary' }
  ]
);

const locations: Location[] = [
  { id: 'admin1', name: 'Main Office Building', type: 'Building', position: [-44, 0, -42], description: 'Corporate headquarters with executive offices.', color: '#3b82f6', zone: 'admin', design: { floors: 16, width: 34, depth: 28 } },
  { id: 'admin2', name: 'HR & Finance Block', type: 'Building', position: [-112, 0, -40], description: 'Administrative offices for HR and Finance departments.', color: '#1d4ed8', zone: 'admin', design: { floors: 8 } },

  { id: 'rd1', name: 'Research Lab A', type: 'Building', position: [44, 0, 42], description: 'Advanced research and development facility.', color: '#ef4444', zone: 'research', design: { floors: 6, width: 34, depth: 28 } },
  { id: 'rd2', name: 'Innovation Center', type: 'Building', position: [114, 0, 42], description: 'Collaborative space for innovation and prototyping.', color: '#ef4444', zone: 'research', design: { floors: 5, width: 28, depth: 28 } },
  { id: 'rd3', name: 'Research Lab B', type: 'Building', position: [80, 0, 102], description: 'Clean rooms and test floors.', color: '#ef4444', zone: 'research', design: { floors: 4, width: 40, depth: 24 } },

  { id: 'conf1', name: 'Main Conference Hall', type: 'Building', position: [-44, 0, 42], description: 'Large conference facility for corporate events.', color: '#84cc16', zone: 'conference', design: { floors: 4, width: 34, depth: 28 } },
  { id: 'conf2', name: 'Training Center', type: 'Building', position: [-116, 0, 102], description: 'Employee training and development center.', color: '#fb923c', zone: 'conference', design: { floors: 5 } },

  { id: 'cafe1', name: 'Main Cafeteria', type: 'Restaurant', position: [44, 0, -42], description: 'Central dining facility for employees.', color: '#a78bfa', zone: 'cafeteria' },
  { id: 'cafe2', name: 'Coffee Shop', type: 'Cafe', position: [90, 0, -36], description: 'Casual coffee shop and break area.', color: '#60a5fa', zone: 'cafeteria', design: { floors: 2 } },

  { id: 'clinic1', name: 'Medical Center', type: 'Hospital', position: [-112, 0, 42], description: 'On-site medical facility for employees.', color: '#8b5cf6', zone: 'clinic', design: { floors: 4 } },

  { id: 'park1', name: 'Main Parking Structure', type: 'Building', position: [-80, 0, -102], description: 'Multi-level employee parking facility.', color: '#4ade80', zone: 'parking', design: { floors: 5, width: 50, depth: 28 } },
  { id: 'park2', name: 'Visitor Parking', type: 'Building', position: [50, 0, -102], description: 'Dedicated visitor parking area.', color: '#4ade80', zone: 'parking', design: { floors: 3, width: 40, depth: 28 } },

  { id: 'sec1', name: 'Security Command Center', type: 'Building', position: [122, 0, -102], description: 'Main security operations center.', color: '#64748b', zone: 'security', design: { floors: 4 } },
  { id: 'sec2', name: 'Entry Gate Complex', type: 'Building', position: [190, 0, 34], description: 'Main entrance security checkpoint.', color: '#64748b', zone: 'security', design: { floors: 2 } }
];

export const corporateCampusData: CityData = { locations, roads };
