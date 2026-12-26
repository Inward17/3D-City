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
  { id: 'admin1', name: 'Main Office Building', type: 'Building', position: [-28, 0, -25], description: 'Corporate headquarters with executive offices.', color: '#3b82f6', zone: 'admin', design: { floors: 16, width: 27, depth: 20 } },
  { id: 'admin2', name: 'HR & Finance Block', type: 'Building', position: [-99, 0, -26], description: 'Administrative offices for HR and Finance departments.', color: '#1d4ed8', zone: 'admin', design: { floors: 8, width: 27, depth: 22 } },

  { id: 'rd1', name: 'Research Lab A', type: 'Building', position: [64, 0, 32], description: 'Advanced research and development facility.', color: '#ef4444', zone: 'research', design: { floors: 6, width: 28, depth: 34 } },
  { id: 'rd2', name: 'Innovation Center', type: 'Building', position: [100, 0, 30], description: 'Collaborative space for innovation and prototyping.', color: '#ef4444', zone: 'research', design: { floors: 5, width: 27, depth: 30 } },
  { id: 'rd3', name: 'Research Lab B', type: 'Building', position: [65, 0, 110], description: 'Clean rooms and test floors.', color: '#ef4444', zone: 'research', design: { floors: 4, width: 27, depth: 38 } },

  { id: 'conf1', name: 'Main Conference Hall', type: 'Building', position: [-64, 0, 33], description: 'Large conference facility for corporate events.', color: '#84cc16', zone: 'conference', design: { floors: 4, width: 27, depth: 36 } },
  { id: 'conf2', name: 'Training Center', type: 'Building', position: [-99, 0, 117], description: 'Employee training and development center.', color: '#fb923c', zone: 'conference', design: { floors: 5, width: 27, depth: 24 } },

  { id: 'cafe1', name: 'Main Cafeteria', type: 'Restaurant', position: [26, 0, -56], description: 'Central dining facility for employees.', color: '#a78bfa', zone: 'cafeteria', design: { floors: 4, width: 22, depth: 24 } },
  { id: 'cafe2', name: 'Coffee Shop', type: 'Cafe', position: [29, 0, -24], description: 'Casual coffee shop and break area.', color: '#60a5fa', zone: 'cafeteria', design: { floors: 2, width: 28, depth: 18 } },

  { id: 'clinic1', name: 'Medical Center', type: 'Hospital', position: [-100, 0, 30], description: 'On-site medical facility for employees.', color: '#8b5cf6', zone: 'clinic', design: { floors: 4, width: 27, depth: 30 } },

  { id: 'park1', name: 'Main Parking Structure', type: 'Building', position: [-64, 0, -106], description: 'Multi-level employee parking facility.', color: '#4ade80', zone: 'parking', design: { floors: 5, width: 28, depth: 46 } },
  { id: 'park2', name: 'Visitor Parking', type: 'Building', position: [64, 0, -107], description: 'Dedicated visitor parking area.', color: '#4ade80', zone: 'parking', design: { floors: 3, width: 28, depth: 44 } },

  { id: 'sec1', name: 'Security Command Center', type: 'Building', position: [135, 0, -119], description: 'Main security operations center.', color: '#64748b', zone: 'security', design: { floors: 4, width: 28, depth: 20 } },
  { id: 'sec2', name: 'Entry Gate Complex', type: 'Building', position: [184, 0, 34], description: 'Main entrance security checkpoint.', color: '#64748b', zone: 'security', design: { floors: 2 } }
];

export const corporateCampusData: CityData = { locations, roads };
