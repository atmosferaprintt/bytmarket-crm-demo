import { beforeAll, expect, it } from 'vitest';
import { generate } from './generate';
import { applyOp } from './ops';
import type { DB, Settings } from './types';

let base: DB;
beforeAll(() => { base = generate(); });
const ctx = { actorId: 'e-gadzhiev', at: '2026-11-05T12:00' };
const style: NonNullable<Settings['documentStyle']> = { font: 'serif', fontSize: 11, titleSize: 18, borders: true, borderWidth: 0.3, borderColor: '#123ABC' };

it('adds optional style to a legacy database and records the change', () => {
  const db = structuredClone(base);
  delete db.settings.documentStyle;
  applyOp(db, 'settings.update', { patch: { documentStyle: style } }, ctx);
  expect(db.settings.documentStyle).toEqual(style);
  expect(db.audit.at(-1)?.text).toBe('оформление документов');
  const edited = { ...style, font: 'sans', fontSize: 14, titleSize: 24, borders: false, borderWidth: 1 };
  applyOp(db, 'settings.update', { patch: { documentStyle: edited } }, ctx);
  expect(db.settings.documentStyle).toEqual(edited);
});

it('rejects incomplete and invalid style objects without committing other changes', () => {
  const invalid = [
    {}, null, { ...style, font: 'script' }, { ...style, fontSize: 8 }, { ...style, fontSize: 15 },
    { ...style, titleSize: 13 }, { ...style, titleSize: 25 }, { ...style, fontSize: '11' },
    { ...style, fontSize: NaN }, { ...style, titleSize: Infinity }, { ...style, borders: 'true' },
    { ...style, borderWidth: 0.09 }, { ...style, borderWidth: 1.01 },
    { ...style, borderColor: '#fff' }, { ...style, borderColor: 'red' }, { ...style, borderColor: '#12345G' },
  ];
  for (const documentStyle of invalid) {
    const db = structuredClone(base);
    db.settings.documentStyle = { ...style };
    const original = structuredClone(db.settings);
    const auditLength = db.audit.length;
    expect(() => applyOp(db, 'settings.update', { patch: { company: { name: 'Must not persist' }, documentStyle } }, ctx)).toThrow();
    expect(db.settings).toEqual(original);
    expect(db.audit).toHaveLength(auditLength);
  }
});
