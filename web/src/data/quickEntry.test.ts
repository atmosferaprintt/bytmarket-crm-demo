import { beforeAll, describe, expect, it } from 'vitest';
import { generate } from './generate';
import { applyOp } from './ops';
import { stockRow } from './idx';
import { findByBarcode, searchProducts } from './search';
import { makeEan13 } from './codes';
import type { DB, QuickEntryLine } from './types';

let base: DB;
beforeAll(() => { base = generate(); });
function fixture() {
  const db = structuredClone(base);
  const actorId = db.employees.find(e => e.roles.includes('owner'))!.id;
  const p = db.products.find(p => p.active)!;
  const row = stockRow(db, p.id, 'warehouse');
  const op = (type: string, payload: unknown) => applyOp(db, type, payload, { actorId, at: '2026-12-03T15:00' });
  const line = (qty = 0): QuickEntryLine => ({ productId: p.id, qty, expectedQty: row.onHand });
  const save = (lines = [line()], expectedVersion = 0) => op('stock.quickDraft.save', { draftId: 'test-draft', expectedVersion, lines });
  const commit = () => op('stock.quickEntry', { draftId: 'test-draft', expectedVersion: 1 });
  return { db, actorId, p, row, op, line, save, commit };
}

describe('quick warehouse entry', () => {
  it('accepts zero and stores durable idempotency through serialization, without overwriting newer stock', () => {
    const f = fixture(); f.save(); const first = f.commit();
    expect(f.row.onHand).toBe(0);
    const db: DB = JSON.parse(JSON.stringify(f.db));
    applyOp(db, 'stock.count', { location: 'warehouse', lines: [{ productId: f.p.id, qty: 25 }] }, { actorId: f.actorId, at: '2026-12-03T15:01' });
    const docs = db.stockDocs.length;
    const retry = applyOp(db, 'stock.quickEntry', { draftId: 'test-draft', expectedVersion: 1 }, { actorId: f.actorId, at: '2026-12-03T15:02' });
    expect(retry.id).toBe(first.id);
    expect(stockRow(db, f.p.id, 'warehouse').onHand).toBe(25);
    expect(db.stockDocs).toHaveLength(docs);
    expect(db.quickEntryDrafts).toHaveLength(0);
    expect(() => f.save()).toThrow(/проведён/);
  });
  it('rejects duplicate, negative and oversized lines without stock changes', () => {
    const f = fixture(), before = f.row.onHand;
    expect(() => f.save([f.line(), f.line()])).toThrow(/дважды/);
    expect(() => f.save([f.line(-1)])).toThrow();
    expect(() => f.save(Array.from({ length: 501 }, () => f.line()))).toThrow();
    expect(f.row.onHand).toBe(before);
    expect(f.db.quickEntryDrafts ?? []).toHaveLength(0);
  });
  it('rejects changed stock atomically and retains draft for correction', () => {
    const f = fixture(); f.save(); f.row.onHand += 2;
    const before = f.row.onHand, docs = f.db.stockDocs.length;
    expect(() => f.commit()).toThrow(/изменился/);
    expect(f.row.onHand).toBe(before); expect(f.db.stockDocs).toHaveLength(docs);
    expect(f.db.quickEntryDrafts).toHaveLength(1);
  });
  it('checks version, rejects unsaved lines and preserves an unfinished quantity', () => {
    const f = fixture(); f.save();
    expect(() => f.save()).toThrow(/другом окне/);
    expect(() => f.op('stock.quickEntry', { draftId: 'test-draft', expectedVersion: 1, lines: [f.line(12)] })).toThrow(/сохраните/);
    f.op('stock.quickDraft.save', { draftId: 'test-draft', expectedVersion: 1, lines: [f.line()], current: { productId: f.p.id, qty: '', expectedQty: f.row.onHand }, scan: '' });
    expect(f.db.quickEntryDrafts![0].current?.qty).toBe('');
    expect(() => f.op('stock.quickEntry', { draftId: 'test-draft', expectedVersion: 2 })).toThrow(/Завершите/);
  });
  it('isolates drafts between employees and enforces count permission', () => {
    const f = fixture(); f.save();
    const warehouse = f.db.employees.find(e => e.roles.includes('warehouse'))!;
    expect(() => applyOp(f.db, 'stock.quickEntry', { draftId: 'test-draft', expectedVersion: 1 }, { actorId: warehouse.id, at: '2026-12-03T15:01' })).toThrow(/не найден/);
    const cashier = f.db.employees.find(e => e.roles.includes('seller'))!;
    expect(() => applyOp(f.db, 'stock.quickDraft.save', { draftId: 'other', expectedVersion: 0, lines: [] }, { actorId: cashier.id, at: '2026-12-03T15:01' })).toThrow(/недоступно/);
  });
});

describe('additional product barcodes', () => {
  const barcode = makeEan13('299999999991');
  it('binds without stock changes, finds aliases and preserves them on normal product edits', () => {
    const f = fixture(), before = structuredClone(f.db.stock);
    f.op('product.bindBarcode', { productId: f.p.id, pack: 'pcs', qty: 1, barcode });
    expect(f.db.stock).toEqual(before);
    expect(findByBarcode(f.db, barcode)?.p.id).toBe(f.p.id);
    expect(searchProducts(f.db, barcode).list[0].p.id).toBe(f.p.id);
    f.op('product.update', { productId: f.p.id, patch: { packs: f.p.packs.map(({ barcodes: _aliases, ...pack }) => pack) } });
    expect(findByBarcode(f.db, barcode)?.p.id).toBe(f.p.id);
    expect(f.p.packs[0].barcodes).toContain(barcode);
  });
  it('uses the alias pack quantity during picking', () => {
    const f = fixture();
    const pr = f.db.products.find(p => p.active && p.packs.some(pk => pk.qty > 1))!;
    const pack = pr.packs.find(pk => pk.qty > 1)!;
    f.op('product.bindBarcode', { productId: pr.id, pack: pack.key, qty: pack.qty, barcode });
    const order = structuredClone(f.db.orders.find(o => o.lines.length > 0)!);
    order.id = 'alias-picking-order'; order.state = 'confirmed'; order.pick = 'none'; order.pickScans = [];
    order.lines = [{ ...order.lines[0], productId: pr.id, qty: pack.qty, shipped: 0 }];
    f.db.orders.push(order);
    f.op('order.pickScan', { orderId: order.id, barcode });
    expect(order.pickScans![0].qty).toBe(pack.qty);
    expect(order.pickScans![0].productId).toBe(pr.id);
  });
  it('rejects duplicate primary/alias codes, invalid EAN and incorrect pack quantity', () => {
    const f = fixture();
    const bind = (code: string, qty = 1) => f.op('product.bindBarcode', { productId: f.p.id, pack: 'pcs', qty, barcode: code });
    expect(() => bind(f.p.packs[0].barcode)).toThrow(/используется/);
    expect(() => bind('12345678')).toThrow(/EAN/);
    expect(() => bind(barcode, 2)).toThrow(/не совпадает/);
    bind(barcode);
    expect(() => bind(barcode)).toThrow(/используется/);
    const other = f.db.products.find(p => p.id !== f.p.id)!;
    expect(() => f.op('product.update', { productId: other.id, patch: { packs: [{ key: 'pcs', qty: 1, name: 'шт', barcode }] } })).toThrow(/уже/);
  });
});
