// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localRepo } from '../lib/localRepo';
import { useCityStore } from '../store/cityStore';
import { useProjectStore } from '../store/projectStore';
import { AddMenu } from './AddMenu';
import { CityViewer } from './CityViewer';
import { LocationComments } from './LocationComments';

// No graphics card here; the scene has its own checks in a real browser.
vi.mock('./CityScene', () => ({ CityScene: () => null }));
vi.mock('./MapBackground', () => ({ MapBackground: () => null }));

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (id: string) => render(
  <RouterProvider router={createMemoryRouter(
    [{ path: '/project/:id', element: <CityViewer /> }, { path: '/projects', element: <p>List</p> }],
    { initialEntries: [`/project/${id}`] }
  )} />
);

describe('the viewer', () => {
  it('opens a project, and its panels follow the store', async () => {
    const project = await localRepo.createProject({
      name: 'Riverside', description: '', model_type: 'planning', sectors: ['commercial'], theme: 'default'
    });
    open(project.id);
    await screen.findByText('Riverside', undefined, { timeout: 10_000 });
    await waitFor(() => expect(useCityStore.getState().locations.length).toBeGreaterThan(0));

    const building = useCityStore.getState().locations[0];
    useCityStore.setState({ selectedLocation: building });
    expect((await screen.findAllByText(building.name)).length).toBeGreaterThan(0);

    const sectors = screen.getAllByRole('button').find(b => b.getAttribute('aria-pressed') === 'false')!;
    fireEvent.click(sectors);
    expect(sectors.getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when there is no such project', async () => {
    useProjectStore.setState({ projects: [] });
    open('nowhere');
    expect(await screen.findByRole('heading', { name: 'Project not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All projects' })).toBeTruthy();
  });
});

it('the add menu opens, picks and closes from the keyboard', () => {
  render(<AddMenu />);
  const opener = screen.getByRole('button', { name: 'Add to city' });
  fireEvent.click(opener);
  expect(opener.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(screen.getByRole('button', { name: /Add building/ }), { key: 'Escape' });
  expect(opener.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(opener);

  fireEvent.click(opener);
  fireEvent.click(screen.getByRole('button', { name: /Add building/ }));
  fireEvent.click(screen.getByRole('button', { name: 'School' }));
  expect(useCityStore.getState()).toMatchObject({ isPlacingBuilding: true, buildingTypeToPlace: 'School' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel placement' }));
  expect(useCityStore.getState().isPlacingBuilding).toBe(false);
});

it('comments are added, kept, and never lost when there is no room', async () => {
  useCityStore.setState({ currentProjectId: 'p', comments: {} });
  const saving = vi.spyOn(localRepo, 'setComments').mockResolvedValue();
  const close = vi.fn();
  const show = () => render(<LocationComments locationId="b" locationName="Hall" onClose={close} />);
  show();
  const box = () => screen.getByRole('textbox', { name: 'New comment' });
  fireEvent.change(box(), { target: { value: 'Too tall' } });
  fireEvent.click(screen.getByRole('button', { name: /^Add/ }));
  expect(await within(screen.getByRole('dialog')).findByText('Too tall')).toBeTruthy();
  expect(saving).toHaveBeenCalledWith('p', 'b', [expect.objectContaining({ content: 'Too tall', type: 'note' })]);
  expect((box() as HTMLTextAreaElement).value).toBe('');

  saving.mockRejectedValue(new Error('This browser has no room left.'));
  fireEvent.change(box(), { target: { value: 'Keep me' } });
  fireEvent.click(screen.getByRole('button', { name: /^Add/ }));
  expect((await screen.findByRole('alert')).textContent).toBe('That was not saved. This browser has no room left.');
  expect((box() as HTMLTextAreaElement).value).toBe('Keep me');
  saving.mockRestore();

  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(close).toHaveBeenCalled();
});
