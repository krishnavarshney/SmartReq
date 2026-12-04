import { describe, expect, it } from 'vitest';
import { COUNT_KEY, countBy, findVisualizableData } from './visualizable';

describe('findVisualizableData', () => {
  it('finds nested lists, plots numbers and offers counts for categorical fields', () => {
    const data = {
      meta: { page: 1 },
      data: {
        items: [
          { id: 1, name: 'a', status: 'open', total: 10 },
          { id: 2, name: 'b', status: 'closed', total: 4 },
          { id: 3, name: 'c', status: 'open', total: 7 },
        ],
      },
    };
    const [first] = findVisualizableData(data);
    expect(first).toMatchObject({ path: 'data.items', kind: 'rows', valueKeys: ['id', 'total'], groupKeys: ['status'] });
  });

  it('charts lists with no numbers by counting', () => {
    const [c] = findVisualizableData([{ role: 'admin' }, { role: 'user' }, { role: 'user' }]);
    expect(c).toMatchObject({ kind: 'rows', valueKeys: [], groupKeys: ['role'] });
    expect(countBy(c.array, 'role')).toEqual([
      { label: 'user', count: 2 },
      { label: 'admin', count: 1 },
    ]);
    expect(COUNT_KEY).toBe('__count');
  });

  it('handles number arrays, repeating strings and objects with numeric fields', () => {
    const out = findVisualizableData({ stats: { cpu: 0.4, memory: 512, id: 9 }, series: [3, 1, 4], tags: ['x', 'y', 'x'] });
    expect(out.map((c) => `${c.path}:${c.kind}`)).toEqual(['series:numbers', 'stats:fields', 'tags:values']);
    expect(out[1].array).toEqual([
      { field: 'cpu', value: 0.4 },
      { field: 'memory', value: 512 },
    ]);
  });

  it('returns nothing for bodies without chartable data', () => {
    expect(findVisualizableData({ id: 1, name: 'x', email: 'e' })).toEqual([]);
    expect(findVisualizableData([])).toEqual([]);
    expect(findVisualizableData({ ids: ['a', 'b', 'c', 'd'] })).toEqual([]);
  });
});
