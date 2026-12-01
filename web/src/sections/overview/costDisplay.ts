/** Missing cost never becomes a numeric zero in profit and margin displays. */
export function costDataLabel(knownShare: number): string | null {
  return knownShare <= 0 ? 'Нет данных' : knownShare < 1 ? 'Неполные данные' : null;
}
export function aggregateCostLabel(rows: { lines: number; knownLines: number }[]): string | null {
  const lines = rows.reduce((n, r) => n + r.lines, 0);
  const known = rows.reduce((n, r) => n + r.knownLines, 0);
  return costDataLabel(lines ? known / lines : 1);
}
