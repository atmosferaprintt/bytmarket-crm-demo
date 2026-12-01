import { expect, it } from 'vitest';
import { aggregateCostLabel, costDataLabel } from './costDisplay';
it('does not present missing or partially known cost as zero profit', () => {
  expect(costDataLabel(0)).toBe('Нет данных');
  expect(aggregateCostLabel([{ lines: 1, knownLines: 0 }])).toBe('Нет данных');
  expect(aggregateCostLabel([{ lines: 1, knownLines: 1 }, { lines: 1, knownLines: 0 }])).toBe('Неполные данные');
  expect(aggregateCostLabel([{ lines: 1, knownLines: 1 }])).toBeNull();
  expect(aggregateCostLabel([])).toBeNull();
});
