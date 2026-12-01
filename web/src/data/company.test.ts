import { beforeAll, expect, it } from 'vitest';
import { generate } from './generate';
import { applyOp } from './ops';
import type { DB } from './types';

let base: DB;
beforeAll(() => { base = generate(); });
const ctx = { actorId: 'e-gadzhiev', at: '2026-11-05T12:00' };
it('adds optional bank details to legacy settings and allows clearing them', () => {
  const db = structuredClone(base);
  delete db.settings.company.bik;
  delete db.settings.company.correspondentAccount;
  delete db.settings.company.kpp;
  applyOp(db, 'settings.update', { patch: { company: { bik: '123 456 789', correspondentAccount: '12345678901234567890', kpp: '123456789' } } }, ctx);
  expect(db.settings.company).toMatchObject({ bik: '123456789', correspondentAccount: '12345678901234567890', kpp: '123456789' });
  applyOp(db, 'settings.update', { patch: { company: { bik: '', correspondentAccount: '', kpp: '' } } }, ctx);
  expect(db.settings.company).toMatchObject({ bik: '', correspondentAccount: '', kpp: '' });
});
it('rejects malformed bank details without changing the existing settings', () => {
  for (const company of [{ bik: '12345678' }, { bik: 'abcdefghi' }, { correspondentAccount: '1'.repeat(21) }, { correspondentAccount: 'a'.repeat(20) }]) {
    const db = structuredClone(base);
    const original = structuredClone(db.settings.company);
    expect(() => applyOp(db, 'settings.update', { patch: { company } }, ctx)).toThrow(/БИК|Корреспондентский/);
    expect(db.settings.company).toEqual(original);
  }
});

it('retains a supplied incomplete correspondent account without adding digits', () => {
  const db = structuredClone(base);
  const provided = '1234567890123456';
  applyOp(db, 'settings.update', { patch: { company: { correspondentAccount: provided } } }, ctx);
  expect(db.settings.company.correspondentAccount).toBe(provided);
});
