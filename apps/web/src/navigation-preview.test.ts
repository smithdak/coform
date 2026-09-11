import { expect, test } from 'vitest';
import { navigationPreview } from './navigation-preview';

test('crowded navigation retains the selected older item and pending responses without growing', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({ id: String(index), waiting: index >= 10 }));
  const preview = navigationPreview(items, '19', item => item.waiting);
  expect(preview.map(item => item.id)).toEqual(['10', '11', '19']);
  expect(items).toHaveLength(20);
});

test('a selected channel outside the recent preview stays visible without duplicates', () => {
  const channels = ['design', 'discovery', 'engineering', 'general', 'releases'].map(id => ({ id }));
  expect(navigationPreview(channels, 'releases').map(item => item.id)).toEqual(['design', 'discovery', 'releases']);
  expect(navigationPreview(channels, 'design').map(item => item.id)).toEqual(['design', 'discovery', 'engineering']);
  expect(navigationPreview([], 'missing')).toEqual([]);
});
