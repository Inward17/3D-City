import type React from 'react';
import { Building, Store, Briefcase, School, Cross as Hospital, Trees as Tree, Landmark as Government, Train, Factory, Coffee, Video, Car, Shield } from 'lucide-react';

export interface Sector {
  id: string;
  label: string;
  icon: React.ElementType;
}

const planning: Sector[] = [
  { id: 'residential', label: 'Residential', icon: Building },
  { id: 'commercial', label: 'Commercial', icon: Store },
  { id: 'industrial', label: 'Industrial', icon: Factory },
  { id: 'education', label: 'Education', icon: School },
  { id: 'healthcare', label: 'Healthcare', icon: Hospital },
  { id: 'green', label: 'Parks', icon: Tree },
  { id: 'government', label: 'Government', icon: Government },
  { id: 'transportation', label: 'Transportation', icon: Train }
];

const corporate: Sector[] = [
  { id: 'admin', label: 'Administration', icon: Building },
  { id: 'research', label: 'Research', icon: Briefcase },
  { id: 'cafeteria', label: 'Cafeteria', icon: Coffee },
  { id: 'conference', label: 'Conference', icon: Video },
  { id: 'clinic', label: 'Clinic', icon: Hospital },
  { id: 'parking', label: 'Parking', icon: Car },
  { id: 'security', label: 'Security', icon: Shield }
];

export const sectorsOf = (modelType: 'planning' | 'corporate') => (modelType === 'planning' ? planning : corporate);

export const sectorIds = (modelType: 'planning' | 'corporate') => sectorsOf(modelType).map(s => s.id);
