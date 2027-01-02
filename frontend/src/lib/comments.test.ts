// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { Comment, commentsFrom } from './comments';
import { localRepo } from './localRepo';
import { readPlanFile, toPlanFile } from './planFile';

const note: Comment = { id: '1', author: 'You', content: 'Hi', timestamp: '2026-01-01T00:00:00.000Z', type: 'note' };

it('takes only whole comments', () => {
  expect(commentsFrom([note, { id: 2 }, null, { ...note, extra: 1 }])).toEqual([note, note]);
  expect(commentsFrom('nonsense')).toEqual([]);
});

it('comments go where the plan goes, and with the building they are about', async () => {
  const project = await localRepo.createProject({ name: 'P', description: '', model_type: 'planning', sectors: ['commercial'] });
  const [{ id }, other] = (await localRepo.getCity(project.id)).locations;
  await localRepo.setComments(project.id, id, [note]);
  const city = await localRepo.getCity(project.id);
  expect(city.comments).toEqual({ [id]: [note] });

  const file = readPlanFile(toPlanFile(project, { ...city, comments: { ...city.comments, gone: [note] } }));
  expect(file.city.comments).toEqual({ [id]: [note] });

  // Back to a layout from before the remark, which has not been taken back.
  await localRepo.replaceCity(project.id, { ...city, comments: { [id]: [], [other.id]: [note] } });
  expect((await localRepo.getCity(project.id)).comments).toEqual({ [id]: [note], [other.id]: [note] });

  await localRepo.deleteLocation(project.id, id);
  expect((await localRepo.getCity(project.id)).comments).toEqual({ [other.id]: [note] });
});
