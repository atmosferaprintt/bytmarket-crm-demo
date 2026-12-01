import { describe, it, expect } from 'vitest';
import { emptyBusiness } from '../../../server/core';
import { applyOp } from './ops';
import { isProductBarcode } from './codes';
const ctx = { actorId: 'owner', at: '2026-12-02T02:30' };
function row(key = 'file:1', barcode = '8690394701298') { return { name: 'Порошок', brand: 'ABC', category: 'Стирка', box: 30, barcode, sku: key, source: { key, file: 'supplier.xlsx', row: 5, date: '2026-11-18', supplier: 'Поставщик', price: 45.60, priceKind: 'supplier', originalBarcode: barcode, availability: '1000', note: '' } }; }
describe('catalog import and subsequent physical count', () => {
  it('keeps supplier balances out of stock; keeps kopecks and combines exact barcode matches', () => {
    const db = emptyBusiness('2026-12-02');
    applyOp(db, 'catalog.import', { priceMode: 'purchase', rows: [row(), row('other:2')] }, ctx);
    expect(db.products).toHaveLength(1);
    expect(db.products[0]).toMatchObject({ active: false, cost: 45.6, retailPrice: 0 });
    expect(db.products[0].catalogSources).toHaveLength(2);
    expect(db.stock).toHaveLength(0);
    expect(db.payments).toHaveLength(0);
    applyOp(db, 'catalog.import', { priceMode: 'purchase', rows: [row()] }, ctx);
    expect(db.products).toHaveLength(1);
    expect(db.products[0].catalogSources).toHaveLength(2);
    applyOp(db, 'stock.count', { location: 'warehouse', lines: [{ productId: db.products[0].id, qty: 61 }], comment: 'Начальный пересчёт' }, ctx);
    expect(db.stock.find(x=>x.location==='warehouse')?.onHand).toBe(61);
    applyOp(db, 'stock.count', { location: 'warehouse', lines: [{ productId: db.products[0].id, qty: 29 }] }, ctx);
    expect(db.stock.find(x=>x.location==='warehouse')?.onHand).toBe(29);
    expect(db.stockDocs).toHaveLength(2);
  });
  it('rolls back all rows if any row fails', () => {
    const db = emptyBusiness('2026-12-02');
    expect(() => applyOp(db, 'catalog.import', { priceMode: 'purchase', rows: [row(), { ...row('second'), box: -1 }] }, ctx)).toThrow();
    expect(db.products).toHaveLength(0); expect(db.brands).toHaveLength(1); expect(db.audit).toHaveLength(0);
  });
  it('does not import a reference document as sale, stock or purchase', () => {
    const db = emptyBusiness('2026-12-02'), r=row();r.source.priceKind='reference';
    applyOp(db, 'catalog.import', { priceMode: 'sale', rows: [r] }, ctx);
    expect(db.products[0]).toMatchObject({ active: false, cost: null, retailPrice: 0 });
    expect(db.orders).toHaveLength(0); expect(db.stock).toHaveLength(0);
  });
  it('preserves an EAN-8 as printed, rejects corrupted codes', () => {
    expect(isProductBarcode('96045299')).toBe(true);
    expect(isProductBarcode('96045298')).toBe(false);
    expect(isProductBarcode('8690394701298')).toBe(true);
    const db=emptyBusiness('2026-12-02'); applyOp(db, 'catalog.import', {priceMode:'purchase',rows:[row('ean8','96045299')]},ctx);
    expect(db.products[0].packs[0].barcode).toBe('96045299');
  });
});
