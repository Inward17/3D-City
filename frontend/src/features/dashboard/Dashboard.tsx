import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { FolderOpen, LayoutGrid, List, Loader2, Plus, Search, X } from 'lucide-react';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { removeLeftovers, unreadLeftovers } from '../../lib/localRepo';
import { saveFile } from '../../lib/savePlanFile';
import { PageShell } from '../../components/PageShell';
import { ProjectCard } from './components/ProjectCard';
import { useDashboard, SortOption, FilterType } from './hooks/useDashboard';

export function Dashboard() {
  useEffect(() => { document.title = 'Projects · 3D City Planner'; }, []);
  const filePicker = useRef<HTMLInputElement>(null);
  const [leftovers, setLeftovers] = useState<string | null>(null);
  const [removingLeftovers, setRemovingLeftovers] = useState(false);
  const {
    loading, total, unopenable, error, setError, success, searchTerm, setSearchTerm, sortBy, setSortBy,
    filterType, setFilterType, viewMode, setViewMode, openDropdown, setOpenDropdown,
    editingProject, editingName, setEditingName, editInputRef, handleEditStart, handleEditSave, handleEditKeyDown,
    deleteConfirm, setDeleteConfirm, deleteLoading, handleDelete, filteredAndSortedProjects,
    handleExport, handleDuplicate, handleOpenFile
  } = useDashboard();
  // Once the projects are read, as that is when the older ones are brought over.
  useEffect(() => { if (!loading) setLeftovers(unreadLeftovers()); }, [loading]);
  const doomed = [...filteredAndSortedProjects, ...unopenable].find(p => p.id === deleteConfirm);

  return (
    <PageShell
      actions={
        <>
          <button type="button" className="btn-ghost" onClick={() => filePicker.current?.click()}>
            <FolderOpen className="h-4 w-4" />
            <span className="sr-only sm:not-sr-only">Open file</span>
          </button>
          <input
            ref={filePicker} type="file" accept=".json,application/json" className="hidden" aria-label="Open a plan file"
            onChange={e => {
              const file = e.target.files?.[0];
              // Cleared so that picking the same file again still counts.
              e.target.value = '';
              if (file) void handleOpenFile(file);
            }}
          />
          <Link to="/create" className="btn-primary !py-2">
            <Plus className="h-4 w-4" /><span className="sr-only sm:not-sr-only">New project</span>
          </Link>
        </>
      }
    >
      {openDropdown && <button type="button" tabIndex={-1} aria-hidden="true" className="fixed inset-0 z-10 cursor-default" onClick={() => setOpenDropdown(null)} />}

      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <h1 className="page-title">Projects</h1>
        {total > 0 && (
          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
            <label className="relative min-w-[12rem] flex-1">
              <span className="sr-only">Search projects</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="search" placeholder="Search" value={searchTerm} onChange={e => setSearchTerm(e.target.value)}
                className="field w-full !pl-9"
              />
            </label>
            <select
              aria-label="Type" value={filterType} onChange={e => setFilterType(e.target.value as FilterType)} className="field"
            >
              <option value="all">All types</option>
              <option value="planning">Cities</option>
              <option value="corporate">Campuses</option>
            </select>
            <select
              aria-label="Sort by" value={sortBy} onChange={e => setSortBy(e.target.value as SortOption)} className="field"
            >
              <option value="date">Last edited</option>
              <option value="name">Name</option>
              <option value="type">Type</option>
            </select>
            <div className="segment">
              {([['grid', LayoutGrid, 'Grid'], ['list', List, 'List']] as const).map(([id, Icon, label]) => (
                <button
                  key={id} type="button" onClick={() => setViewMode(id)} aria-pressed={viewMode === id} aria-label={label} title={label}
                  className={`segment-item !px-2 ${viewMode === id ? 'segment-item-active' : ''}`}
                >
                  <Icon className="h-4 w-4" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-rose-700/30 bg-rose-700/[0.07] px-4 py-2.5 text-sm text-rose-800 dark:text-rose-300">
          {error}
          <button type="button" onClick={() => setError('')} aria-label="Dismiss" className="icon-btn"><X className="h-4 w-4" /></button>
        </div>
      )}
      <p role="status" className={success ? 'mb-5 text-sm text-emerald-800 dark:text-emerald-300' : 'sr-only'}>{success}</p>

      {loading ? (
        <p className="flex items-center gap-2 py-16 text-sm text-[var(--muted)]"><Loader2 className="h-4 w-4 animate-spin" /> Loading projects</p>
      ) : total === 0 ? (
        <div className="grid gap-5 border-y border-[var(--rule)] py-14">
          <p className="max-w-xl font-display text-2xl font-semibold leading-snug" style={{ textWrap: 'balance' }}>
            Pick a place on the map. The planner fetches the ground there and lays out streets to start from.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link to="/create" className="btn-primary"><Plus className="h-4 w-4" /> Start a project</Link>
            <button type="button" className="btn-ghost" onClick={() => filePicker.current?.click()}>
              <FolderOpen className="h-4 w-4" /> Open a plan file
            </button>
          </div>
        </div>
      ) : filteredAndSortedProjects.length === 0 ? (
        <div className="border-y border-[var(--rule)] py-14 text-sm">
          <p className="text-[var(--muted)]">No project matches.</p>
          <button type="button" className="btn-ghost mt-4" onClick={() => { setSearchTerm(''); setFilterType('all'); }}>Clear search</button>
        </div>
      ) : (
        <ul className={viewMode === 'grid' ? 'grid gap-4 sm:grid-cols-2 lg:grid-cols-3' : 'grid gap-2'}>
          {filteredAndSortedProjects.map(project => (
            <ProjectCard
              key={project.id} project={project} isListView={viewMode === 'list'}
              isEditing={editingProject === project.id} editingName={editingName} setEditingName={setEditingName}
              editInputRef={editInputRef} handleEditStart={handleEditStart} handleEditSave={handleEditSave}
              handleEditKeyDown={handleEditKeyDown} isDropdownOpen={openDropdown === project.id}
              toggleDropdown={setOpenDropdown} setDeleteConfirm={setDeleteConfirm}
              onExport={p => void handleExport(p)} onDuplicate={p => void handleDuplicate(p)}
            />
          ))}
        </ul>
      )}

      {unopenable.length > 0 && (
        <section aria-labelledby="unopenable" className="mt-10 border-t border-[var(--rule)] pt-5 text-sm">
          <h2 id="unopenable" className="font-semibold">Cannot be opened in this version</h2>
          <ul className="mt-2 grid gap-1">
            {unopenable.map(({ id, name, reason }) => (
              <li key={id} className="flex items-center justify-between gap-3">
                <span>{name} <span className="text-[var(--muted)]">({reason})</span></span>
                <button type="button" className="btn-ghost" onClick={() => setDeleteConfirm(id)} aria-label={`Delete ${name}`}>Delete</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {leftovers !== null && (
        <section aria-labelledby="leftovers" className="mt-10 border-t border-[var(--rule)] pt-5 text-sm">
          <h2 id="leftovers" className="font-semibold">Some older projects could not be read</h2>
          <p className="mt-1 text-[var(--muted)]">
            An earlier version of the planner left them in this browser, damaged. You can keep what is there as a file.
          </p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-ghost" onClick={() => saveFile(leftovers, 'older-projects.json')}>Download them</button>
            <button type="button" className="btn-ghost" onClick={() => setRemovingLeftovers(true)}>Remove them</button>
          </div>
        </section>
      )}

      {removingLeftovers && (
        <ConfirmDialog
          title="Remove the older projects?" confirm="Remove them"
          onConfirm={() => { removeLeftovers(); setLeftovers(null); setRemovingLeftovers(false); }}
          onCancel={() => setRemovingLeftovers(false)}
        >
          This cannot be undone. Download them first if you might want them back.
        </ConfirmDialog>
      )}

      {doomed && (
        <ConfirmDialog
          title={`Delete ${doomed.name}?`} confirm="Delete project" busy={deleteLoading}
          onConfirm={() => void handleDelete(doomed.id)} onCancel={() => setDeleteConfirm(null)}
        >
          Its city and every saved version go with it. This cannot be undone.
          {'created_at' in doomed && ' Export it to a file first if you might want it back.'}
        </ConfirmDialog>
      )}
    </PageShell>
  );
}
