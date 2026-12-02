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

describe('create a missing product from quick entry', () => {
  it('creates an unpriced card, reuses a brand and changes stock only on confirmation', () => {
    const f = fixture(), before = structuredClone(f.db.stock);
    const code = makeEan13('298999999901');
    const brand = f.db.brands[0];
    const r = f.op('product.createFromScan', { name: 'Новый товар 500 мл', brand: brand.name.toLowerCase(), barcode: code });
    const p = f.db.products.find(p => p.id === r.id)!;
    expect(p.brandId).toBe(brand.id); expect(p.active).toBe(false); expect(p.retailPrice).toBe(0);
    expect(findByBarcode(f.db, code)?.p.id).toBe(p.id); expect(f.db.stock).toEqual(before);
    f.op('stock.quickDraft.save', { draftId: 'created-item', expectedVersion: 0, lines: [{ productId: p.id, qty: 17, expectedQty: 0 }] });
    f.op('stock.quickEntry', { draftId: 'created-item', expectedVersion: 1 });
    expect(stockRow(f.db, p.id, 'warehouse').onHand).toBe(17);
    const count = f.db.products.length;
    expect(() => f.op('product.createFromScan', { name: 'Дубль', barcode: code })).toThrow(/уже есть/);
    expect(f.db.products).toHaveLength(count);
  });
  it('keeps a box code separate from the generated single-unit code and accepts an omitted brand', () => {
    const f = fixture(), code = makeEan13('298999999902');
    const r = f.op('product.createFromScan', { name: 'Товар коробками', barcode: code, packQty: 24 });
    const p = f.db.products.find(p => p.id === r.id)!;
    expect(p.packs[0].barcode).not.toBe(code); expect(findByBarcode(f.db, code)?.pack.key).toBe('box');
    expect(p.packs.find(pk => pk.key === 'box')?.qty).toBe(24);
    expect(f.db.brands.find(b => b.id === p.brandId)?.name).toBe('Без бренда');
    expect(() => f.op('product.createFromScan', { name: '', barcode: makeEan13('298999999903') })).toThrow();
    expect(() => f.op('product.createFromScan', { name: 'Товар', barcode: '123', packQty: 0 })).toThrow();
  });
});

describe('prices when creating from a scan', () => {
  it('stores kopecks per unit, enables sales and allows later price editing without changing stock', () => {
    const f = fixture(), before = structuredClone(f.db.stock);
    const r = f.op('product.createFromScan', { name: 'Товар с ценой', barcode: makeEan13('295999999901'), packQty: 12, cost: 123.45, salePrice: 199.90 });
    const p = f.db.products.find(p => p.id === r.id)!;
    expect(p.cost).toBe(123.45); expect(p.retailPrice).toBe(199.90); expect(p.wholesalePrice).toBe(199.90); expect(p.active).toBe(true);
    f.op('product.update', { productId: p.id, patch: { cost: 130.25, retailPrice: 220.50, wholesalePrice: 210.10 } });
    expect(p.cost).toBe(130.25); expect(p.retailPrice).toBe(220.50); expect(p.wholesalePrice).toBe(210.10);
    expect(f.db.stock).toEqual(before);
  });
  it('allows purchase-only price, and rejects negative, zero, fractional-kopeck and nonfinite amounts atomically', () => {
    const f = fixture();
    const r = f.op('product.createFromScan', { name: 'Без цены продажи', barcode: makeEan13('295999999902'), cost: 80.50 });
    expect(f.db.products.find(p => p.id === r.id)?.active).toBe(false);
    const count = f.db.products.length;
    for (const value of [-1, 0, 1.234, Infinity, NaN]) {
      expect(() => f.op('product.createFromScan', { name: 'Ошибка', barcode: makeEan13('295999999903'), cost: value, salePrice: 150 })).toThrow();
      expect(() => f.op('product.createFromScan', { name: 'Ошибка', barcode: makeEan13('295999999903'), salePrice: value })).toThrow();
    }
    expect(f.db.products).toHaveLength(count);
  });
});

describe('separate retail and wholesale prices from scan', () => {
  it('preserves three independent prices and defaults omitted wholesale to retail', () => {
    const f = fixture();
    const r = f.op('product.createFromScan', { name: 'Раздельные цены', barcode: makeEan13('294999999901'), cost: 90.15, retailPrice: 150.75, wholesalePrice: 120.25 });
    expect(f.db.products.find(p => p.id === r.id)).toMatchObject({ cost: 90.15, retailPrice: 150.75, wholesalePrice: 120.25, active: true });
    const second = f.op('product.createFromScan', { name: 'Одна розничная', barcode: makeEan13('294999999902'), retailPrice: 150.75 });
    expect(f.db.products.find(p => p.id === second.id)).toMatchObject({ retailPrice: 150.75, wholesalePrice: 150.75 });
  });
  it('rejects wholesale above retail, missing retail and invalid separate prices without creating cards', () => {
    const f = fixture(), count = f.db.products.length;
    for (const prices of [{ wholesalePrice: 100 }, { retailPrice: 90, wholesalePrice: 100 }, { retailPrice: -1 }, { retailPrice: 100, wholesalePrice: 0 }, { retailPrice: 100, wholesalePrice: 1.234 }]) {
      expect(() => f.op('product.createFromScan', { name: 'Ошибка', barcode: makeEan13('294999999903'), ...prices })).toThrow();
    }
    expect(f.db.products).toHaveLength(count);
  });
});
