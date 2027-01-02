import { create } from 'zustand';
import { localRepo, type UnopenableProject } from '../lib/localRepo';
import type { SiteScale } from '../utils/siteScale';
import type { StoredCity } from '../lib/planFile';

export interface Project {
  id: string;
  user_id?: string;
  name: string;
  description: string;
  model_type: 'planning' | 'corporate';
  sectors?: string[];
  theme?: string;
  center_lat?: number;
  center_lng?: number;
  zoom?: number;
  /** How much ground the project covers; a district if it does not say. */
  scale?: SiteScale;
  created_at: string;
  updated_at?: string;
}

interface ProjectState {
  projects: Project[];
  /** Kept, but not something this build can open. */
  unopenable: UnopenableProject[];
  loading: boolean;
  /** All of them, or only the one that is wanted now. */
  fetchProjects: (only?: string) => Promise<void>;
  createProject: (project: Omit<Project, 'id' | 'created_at'>) => Promise<string>;
  /** As createProject, but starting from a finished city instead of a template. */
  createProjectWith: (project: Omit<Project, 'id' | 'created_at'>, city: StoredCity) => Promise<string>;
  /** Swap the project's city for another, along with anything that goes with it. */
  replaceCity: (id: string, city: StoredCity, updates?: Partial<Project>) => Promise<void>;
  updateProject: (id: string, updates: Partial<Project>) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
}

/**
 * Projects are stored in the browser via localRepo.
 *
 * This store previously branched between localRepo and Supabase. The Supabase
 * half was unreachable — the flag guarding it was pinned to local storage — and
 * merely importing the client crashed the deployed build, because it threw on a
 * missing VITE_SUPABASE_URL at module load. The branches are gone; localRepo is
 * the single persistence layer.
 */
export const useProjectStore = create<ProjectState>((set) => ({
  projects: [],
  unopenable: [],
  loading: false,

  fetchProjects: async (only) => {
    set({ loading: true });
    try {
      const found = await localRepo.listEveryProject(only);
      set(s => only === undefined ? found : {
        projects: [...found.projects, ...s.projects.filter(p => p.id !== only)],
        unopenable: [...found.unopenable, ...s.unopenable.filter(p => p.id !== only)]
      });
    } finally {
      set({ loading: false });
    }
  },

  createProject: async (project) => {
    // localRepo seeds the project's locations/roads from the template itself.
    const created = await localRepo.createProject(project);
    set((state) => ({ projects: [created, ...state.projects] }));
    return created.id;
  },

  createProjectWith: async (project, city) => {
    const created = await localRepo.createProjectWith(project, city);
    set((state) => ({ projects: [created, ...state.projects] }));
    return created.id;
  },

  replaceCity: async (id, city, updates = {}) => {
    const changes = { ...updates, updated_at: new Date().toISOString() };
    await localRepo.replaceCity(id, city, changes);
    // A new project object, which is what makes an open viewer read its city again.
    set((state) => ({
      projects: state.projects.map((p) => (p.id === id ? { ...p, ...changes } : p)),
    }));
  },

  updateProject: async (id, updates) => {
    await localRepo.updateProject(id, updates);
    set((state) => ({
      projects: state.projects.map((p) =>
        p.id === id ? { ...p, ...updates } : p
      ),
    }));
  },

  deleteProject: async (id) => {
    await localRepo.deleteProject(id);
    set((state) => ({
      projects: state.projects.filter((p) => p.id !== id),
      unopenable: state.unopenable.filter((p) => p.id !== id),
    }));
  },
}));
