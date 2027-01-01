import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { SectorSelector } from './components/SectorSelector';
import { LocationPicker } from './components/LocationPicker';
import { sectorIds } from './sectors';
import { useProjectForm, ProjectFormData } from './hooks/useProjectForm';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { PageShell } from '../../components/PageShell';
import { parseSite } from '../../utils/formatSite';

const TYPES = [
  { id: 'planning', label: 'City', note: 'A street grid with homes, shops and services' },
  { id: 'corporate', label: 'Campus', note: 'Offices, labs, parking and a green' }
] as const;

const LABEL = 'mb-1.5 block text-sm font-semibold';

export function ProjectForm({ mode, initialData }: { mode: 'create' | 'edit'; initialData?: ProjectFormData }) {
  const creating = mode === 'create';
  useEffect(() => {
    document.title = `${creating ? 'New project' : 'Edit project'} · 3D City Planner`;
  }, [creating]);
  const {
    navigate, formData, setFormData, loading, error, showExitPrompt, setShowExitPrompt,
    hasUnsavedChanges, buildingCount, handleSubmit, handleCancel
  } = useProjectForm(mode, initialData);

  return (
    <PageShell
      actions={<button type="button" onClick={handleCancel} className="btn-ghost"><ArrowLeft className="h-4 w-4" /> Projects</button>}
    >
      <form
        onSubmit={handleSubmit}
        className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-12"
      >
        <div className="grid content-start gap-6">
          <h1 className="page-title">{creating ? 'New project' : 'Edit project'}</h1>

          <div>
            <label htmlFor="name" className={LABEL}>Name</label>
            <input
              id="name" value={formData.name} required maxLength={120} autoFocus={creating}
              onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))} className="field w-full"
            />
          </div>

          <div>
            <label htmlFor="description" className={LABEL}>
              Description <span className="font-normal text-[var(--muted)]">(optional)</span>
            </label>
            <textarea
              id="description" rows={2} value={formData.description}
              onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))} className="field block w-full"
            />
          </div>

          {/* Only to start from: a city's streets do not become a campus's. */}
          {creating && <fieldset>
            <legend className={LABEL}>Start from</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {TYPES.map(({ id, label, note }) => (
                <label
                  key={id}
                  className={`cursor-pointer rounded-md border p-3 transition-colors focus-within:ring-2 focus-within:ring-sky-600 ${formData.model_type === id
                    ? 'border-slate-900 bg-slate-900 text-slate-50 dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                    : 'border-[var(--rule)] hover:border-slate-500'}`}
                >
                  <input
                    type="radio" name="model" className="sr-only" checked={formData.model_type === id}
                    onChange={() => setFormData(prev => ({ ...prev, model_type: id, sectors: sectorIds(id) }))}
                  />
                  <span className="block text-sm font-semibold">{label}</span>
                  <span className="mt-0.5 block text-xs leading-relaxed opacity-80">{note}</span>
                </label>
              ))}
            </div>
          </fieldset>}

          <div>
            <div className="flex items-baseline justify-between gap-4">
              <h2 className={LABEL}>Sectors</h2>
              {creating && <p className="text-xs tabular-nums text-[var(--muted)]">{buildingCount} buildings to start with</p>}
            </div>
            <SectorSelector
              modelType={formData.model_type} selectedSectors={formData.sectors}
              onChange={sectors => setFormData(prev => ({ ...prev, sectors }))}
            />
            {formData.sectors.length === 0 && (
              <p className="mt-2 text-xs text-[var(--muted)]">With no sectors the project opens as empty streets.</p>
            )}
          </div>
        </div>

        <div className="flex flex-col lg:sticky lg:top-8 lg:h-[calc(100vh-9rem)] lg:min-h-[480px]">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Site</h2>
              <p className="text-xs leading-relaxed text-[var(--muted)]">Click the map, or paste coordinates. The ground, the rivers and the sun follow from here.</p>
            </div>
            <SiteField
              lat={formData.center_lat} lng={formData.center_lng}
              onChange={(center_lat, center_lng) => setFormData(prev => ({ ...prev, center_lat, center_lng }))}
            />
          </div>
          <div className="h-80 lg:h-auto lg:flex-1">
            <LocationPicker
              lat={formData.center_lat} lng={formData.center_lng} zoom={formData.zoom}
              onChange={(center_lat, center_lng, zoom) => setFormData(prev => ({ ...prev, center_lat, center_lng, zoom }))}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--rule)] pt-5 lg:col-span-2">
          <button type="submit" disabled={loading || (!creating && !hasUnsavedChanges)} className="btn-primary">
            {creating ? 'Create project' : 'Save changes'}
          </button>
          <button type="button" onClick={handleCancel} className="btn-ghost">Cancel</button>
          {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">{error}</p>}
        </div>
      </form>

      {showExitPrompt && (
        <ConfirmDialog
          title="Leave without saving?" confirm="Leave" cancel="Keep editing"
          onConfirm={() => navigate('/projects')} onCancel={() => setShowExitPrompt(false)}
        >
          The changes on this page will be lost.
        </ConfirmDialog>
      )}
    </PageShell>
  );
}

/** Latitude and longitude in one field, the way a map gives them to copy. */
function SiteField({ lat, lng, onChange }: { lat: number; lng: number; onChange: (lat: number, lng: number) => void }) {
  const shown = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  const [draft, setDraft] = useState<string | null>(null);
  const wrong = draft !== null && parseSite(draft) === null;
  return (
    <input
      aria-label="Latitude, longitude" aria-invalid={wrong} value={draft ?? shown}
      title={wrong ? 'Latitude, then longitude, like 18.5204, 73.8567' : undefined}
      onChange={e => {
        setDraft(e.target.value);
        const site = parseSite(e.target.value);
        if (site) onChange(site.lat, site.lng);
      }}
      onBlur={() => setDraft(null)}
      // Enter here is finishing the coordinates, not the form.
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
      className={`field w-52 !py-1.5 font-mono text-xs ${wrong ? '!border-rose-600' : ''}`}
    />
  );
}
