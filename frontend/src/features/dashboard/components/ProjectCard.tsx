import { useState, type KeyboardEvent, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { Copy, Download, MoreHorizontal, Pencil, SlidersHorizontal, Trash2, type LucideIcon } from 'lucide-react';
import type { Project } from '../../../store/projectStore';
import { PlanThumb } from '../../../components/PlanThumb';
import { formatSite } from '../../../utils/formatSite';

export interface ProjectCardProps {
  project: Project;
  isListView: boolean;
  isEditing: boolean;
  editingName: string;
  setEditingName: (val: string) => void;
  editInputRef: RefObject<HTMLInputElement>;
  handleEditStart: (project: Project) => void;
  handleEditSave: () => void;
  handleEditKeyDown: (e: KeyboardEvent) => void;
  isDropdownOpen: boolean;
  toggleDropdown: (id: string | null) => void;
  setDeleteConfirm: (id: string) => void;
  onExport: (project: Project) => void;
  onDuplicate: (project: Project) => void;
}

const NONE: string[] = [];

export function ProjectCard({
  project, isListView, isEditing, editingName, setEditingName, editInputRef,
  handleEditStart, handleEditSave, handleEditKeyDown,
  isDropdownOpen, toggleDropdown, setDeleteConfirm, onExport, onDuplicate
}: ProjectCardProps) {
  const [buildings, setBuildings] = useState<number | null>(null);
  const act = (work: () => void) => () => { toggleDropdown(null); work(); };

  return (
    <li
      className={`group relative rounded-lg border transition-colors hover:border-slate-500 dark:hover:border-slate-400
                  ${isListView ? 'flex items-center gap-4 p-2 pr-3' : 'flex flex-col'} ${isDropdownOpen ? 'z-20' : ''}`}
      style={{ borderColor: 'var(--rule)', background: 'var(--sheet)' }}
    >
      <div className={isListView ? 'w-28 shrink-0 overflow-hidden rounded' : 'overflow-hidden rounded-t-[3px] border-b border-[var(--rule)]'}>
        <PlanThumb projectId={project.id} sectors={project.sectors ?? NONE} onCount={setBuildings} />
      </div>

      <div className={`flex min-w-0 flex-1 items-start gap-2 ${isListView ? '' : 'p-4'}`}>
        <div className="min-w-0 flex-1">
          {isEditing ? (
            <input
              ref={editInputRef} value={editingName} aria-label="Project name"
              onChange={e => setEditingName(e.target.value)} onBlur={handleEditSave} onKeyDown={handleEditKeyDown}
              className="field relative z-10 w-full !py-1 font-semibold"
            />
          ) : (
            <h2 className="truncate font-display text-base font-semibold" style={{ fontStretch: '108%' }}>
              {/* The link covers the card, so all of it opens the project. */}
              <Link to={`/project/${project.id}`} className="after:absolute after:inset-0 after:rounded-lg">{project.name}</Link>
            </h2>
          )}
          {project.description && <p className="mt-0.5 truncate text-sm text-[var(--muted)]">{project.description}</p>}
          <p className={`text-xs leading-relaxed text-[var(--muted)] ${isListView ? 'mt-1' : 'mt-3'}`}>
            {project.model_type === 'planning' ? 'City' : 'Campus'}
            {buildings !== null && `, ${buildings} ${buildings === 1 ? 'building' : 'buildings'}`}
            {' · Edited '}{format(new Date(project.updated_at || project.created_at), 'd MMM yyyy')}
          </p>
          {project.center_lat != null && project.center_lng != null && (
            <p className="font-mono text-[11px] leading-relaxed text-[var(--muted)]">{formatSite(project.center_lat, project.center_lng)}</p>
          )}
        </div>

        <div className="relative z-10">
          <button
            type="button" onClick={() => toggleDropdown(isDropdownOpen ? null : project.id)}
            aria-expanded={isDropdownOpen} aria-label={`Actions for ${project.name}`} className="icon-btn -mr-1 -mt-1 !h-9 !w-9"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
          {isDropdownOpen && (
            <div className="panel absolute right-0 top-full z-20 mt-1 w-48 p-1">
              <Item icon={Pencil} onClick={act(() => handleEditStart(project))}>Rename</Item>
              <Link to={`/edit/${project.id}`} className={ITEM}><SlidersHorizontal className="h-4 w-4" />Site and sectors</Link>
              <Item icon={Copy} onClick={act(() => onDuplicate(project))}>Duplicate</Item>
              <Item icon={Download} onClick={act(() => onExport(project))}>Export file</Item>
              <Item icon={Trash2} danger onClick={act(() => setDeleteConfirm(project.id))}>Delete</Item>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

const ITEM = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-slate-900/[0.07] dark:hover:bg-white/[0.08]';

function Item({ icon: Icon, danger, onClick, children }: {
  icon: LucideIcon; danger?: boolean; onClick: () => void; children: string;
}) {
  return (
    <button type="button" onClick={onClick} className={`${ITEM} ${danger ? 'text-rose-700 dark:text-rose-400' : ''}`}>
      <Icon className="h-4 w-4" />{children}
    </button>
  );
}
