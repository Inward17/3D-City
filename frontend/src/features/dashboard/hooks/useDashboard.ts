import { useState, useEffect, useRef } from 'react';
import { useProjectStore } from '../../../store/projectStore';
import type { Project } from '../../../store/projectStore';
import { localRepo, onOtherTab } from '../../../lib/localRepo';
import { projectDetails, readPlanFile } from '../../../lib/planFile';
import { savePlanFile } from '../../../lib/savePlanFile';

export type SortOption = 'name' | 'date' | 'type';
export type ViewMode = 'grid' | 'list';
export type FilterType = 'all' | 'planning' | 'corporate';

export function useDashboard() {
  const { projects, unopenable, fetchProjects, deleteProject, updateProject, createProjectWith } = useProjectStore();
  const [ready, setReady] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('date');
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [editingProject, setEditingProject] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchProjects()
      .catch(() => setError('Your projects could not be read. Reload the page to try again.'))
      .finally(() => setReady(true));
  }, [fetchProjects]);

  // Made, renamed or deleted in another tab. Once things settle: every edit there says so.
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout>;
    const stop = onOtherTab(() => {
      clearTimeout(soon);
      soon = setTimeout(() => void fetchProjects().catch(() => {}), 500);
    });
    return () => { stop(); clearTimeout(soon); };
  }, [fetchProjects]);

  useEffect(() => {
    if (editingProject && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingProject]);

  const handleDelete = async (projectId: string) => {
    setDeleteLoading(true);
    setError('');
    try {
      await deleteProject(projectId);
      setSuccess('Project deleted');
      setDeleteConfirm(null);
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project');
    } finally {
      setDeleteLoading(false);
    }
  };

  const report = (work: Promise<string | void>, failed: string) => {
    setError('');
    setSuccess('');
    return work
      .then(done => { if (done) { setSuccess(done); setTimeout(() => setSuccess(''), 4000); } })
      .catch(err => setError(err instanceof Error ? err.message : failed));
  };

  const handleExport = (project: Project) => report(
    localRepo.getCity(project.id).then(city => savePlanFile(project, city)), 'The plan could not be exported.'
  );

  const handleDuplicate = (project: Project) => report(
    localRepo.getCity(project.id)
      .then(city => createProjectWith({ ...projectDetails(project), name: `${project.name} (copy)` }, city))
      .then(() => `Copied ${project.name}`), 'The project could not be copied.'
  );

  /** Read a plan somebody exported and make it a project here. */
  const handleOpenFile = (file: File) => report((async () => {
    // Plans run to a few hundred kilobytes; anything this size is something else.
    if (file.size > 10_000_000) throw new Error('That file is too large to be a city plan.');
    const { project, city } = readPlanFile(await file.text());
    await createProjectWith(project, city);
    return `Opened ${project.name}`;
  })(), 'That file could not be opened.');

  const handleEditStart = (project: Project) => {
    setEditingProject(project.id);
    setEditingName(project.name);
  };

  const handleEditSave = async () => {
    if (!editingProject || !editingName.trim()) return;
    
    try {
      await updateProject(editingProject, {
        name: editingName.trim(),
        updated_at: new Date().toISOString()
      });
      setEditingProject(null);
      setEditingName('');
      setSuccess('Project renamed');
      setTimeout(() => setSuccess(''), 3000);
    } catch {
      setError('Failed to update project name');
    }
  };

  const handleEditCancel = () => {
    setEditingProject(null);
    setEditingName('');
  };

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      void handleEditSave();
    } else if (e.key === 'Escape') {
      handleEditCancel();
    }
  };

  // Filter and sort projects
  const filteredAndSortedProjects = projects
    .filter(project => {
      const matchesSearch = project.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                           project.description?.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesFilter = filterType === 'all' || project.model_type === filterType;
      return matchesSearch && matchesFilter;
    })
    .sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return a.name.localeCompare(b.name);
        case 'type':
          return a.model_type.localeCompare(b.model_type);
        case 'date':
        default:
          return new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime();
      }
    });

  return {
    loading: !ready,
    total: projects.length,
    unopenable,
    handleExport,
    handleDuplicate,
    handleOpenFile,
    error,
    setError,
    success,
    setSuccess,
    searchTerm,
    setSearchTerm,
    sortBy,
    setSortBy,
    filterType,
    setFilterType,
    viewMode,
    setViewMode,
    openDropdown,
    setOpenDropdown,
    editingProject,
    editingName,
    setEditingName,
    editInputRef,
    handleEditStart,
    handleEditSave,
    handleEditKeyDown,
    deleteConfirm,
    setDeleteConfirm,
    deleteLoading,
    handleDelete,
    filteredAndSortedProjects
  };
}
