import { beforeAll, describe, expect, it } from 'vitest';
import { generate } from './generate';
import { applyOp, pickingCounts } from './ops';
import type { DB, Order } from './types';
import { stockRow } from './idx';

let base: DB;
beforeAll(() => { base = generate(); });
function fixture() {
  const db = structuredClone(base);
  const actorId = db.employees.find(e => e.roles.includes('owner'))!.id;
  const client = { ...db.clients[0], id: 'picking-client', active: true, creditLimit: 0, deferDays: 0, minOrder: 0 };
  db.clients.push(client);
  const product = db.products.find(p => p.active && p.packs.some(pk => pk.qty > 1))!;
  const pack = product.packs.find(pk => pk.qty > 1)!;
  const row = stockRow(db, product.id, 'warehouse');
  row.onHand = row.reserved + 10000;
  let tick = 0;
  const op = (type: string, payload: unknown) => applyOp(db, type, payload, { actorId, at: `2026-11-05T15:${String(tick++ % 60).padStart(2, '0')}` });
  const make = () => {
    const id = op('order.create', { clientId: client.id, fulfillment: 'pickup', lines: [{ productId: product.id, pack: pack.key, packQty: 1 }, { productId: product.id, pack: 'pcs', packQty: 1 }] }).id!;
    return db.orders.find(o => o.id === id)!;
  };
  const pay = (o: Order, status: 'pending' | 'posted' = 'posted', amount = o.total) => op('payment.client', { clientId: client.id, amount, method: 'transfer', status, allocations: [{ orderId: o.id, amount }] });
  const reserve = (o: Order) => { pay(o); op('order.confirm', { orderId: o.id }); };
  const scan = (o: Order, barcode: string, scanId?: string) => op('order.pickScan', { orderId: o.id, barcode, scanId });
  const complete = (o: Order) => { scan(o, pack.barcode); scan(o, product.packs.find(p => p.key === 'pcs')!.barcode); op('order.pick', { orderId: o.id, stage: 'picked' }); };
  return { db, op, product, pack, row, make, pay, reserve, scan, complete };
}

describe('Оплата, резерв, точная сканированная сборка и отгрузка', () => {
  it('posted payment automatically reserves once; shortage keeps money and creates no reservation', () => {
    const f = fixture(), o = f.make(), before = { ...f.row };
    const result = f.pay(o);
    expect(o.state).toBe('confirmed');
    expect(result.info).toMatch(/зарезервирован/);
    expect(f.row.reserved).toBe(before.reserved + f.pack.qty + 1);
    f.op('order.confirm', { orderId: o.id });
    expect(f.row.reserved).toBe(before.reserved + f.pack.qty + 1);
    const other = f.make();
    f.row.onHand = f.row.reserved;
    const reserved = f.row.reserved;
    const failed = f.pay(other);
    expect(other.state).toBe('request');
    expect(f.row.reserved).toBe(reserved);
    expect(f.db.payments.find(p => p.id === failed.id)?.status).toBe('posted');
    expect(failed.info).toMatch(/оплата сохранена, резерв не создан/);
    expect(other.history.at(-1)?.text).toMatch(/резерв не создан/);
  });

  it('accountant identification reserves a fully allocated request', () => {
    const f = fixture(), o = f.make();
    const paymentId = f.op('payment.client', { clientId: null, amount: o.total, method: 'transfer' }).id;
    const actorId = f.db.employees.find(e => e.roles.includes('accountant'))!.id;
    applyOp(f.db, 'payment.identify', { paymentId, clientId: o.clientId, allocations: [{ orderId: o.id, amount: o.total }] }, { actorId, at: '2026-11-05T15:30' });
    expect(o.state).toBe('confirmed');
  });

  it('does not reserve until full posted payment; owner cannot bypass pending or partial payment', () => {
    const f = fixture(), before = { ...f.row }, o = f.make();
    expect(o.state).toBe('request'); expect(f.row).toEqual(before);
    expect(() => f.op('order.confirm', { orderId: o.id, override: true })).toThrow(/оплат/);
    const p = f.pay(o, 'pending');
    expect(() => f.op('order.confirm', { orderId: o.id })).toThrow(/оплат/);
    f.op('payment.confirm', { paymentId: p.id });
    expect(o.state).toBe('confirmed');
    f.op('order.confirm', { orderId: o.id });
    expect(f.row.reserved).toBe(before.reserved + f.pack.qty + 1);
    expect(f.row.onHand).toBe(before.onHand);
    f.op('order.confirm', { orderId: o.id });
    expect(f.row.reserved).toBe(before.reserved + f.pack.qty + 1);
    const o2 = f.make(); f.pay(o2, 'posted', 1);
    expect(() => f.op('order.confirm', { orderId: o2.id, override: true })).toThrow(/оплат/);
  });

  it('aggregates duplicate SKU lines, scans packs in base units, rejects unknown, foreign and excess goods', () => {
    const f = fixture(), o = f.make(); f.reserve(o);
    expect(() => f.scan(o, 'unknown')).toThrow(/не найден/);
    const foreign = f.db.products.find(p => p.id !== f.product.id)!;
    expect(() => f.scan(o, foreign.packs[0].barcode)).toThrow(/отсутствует/);
    f.scan(o, f.pack.barcode, 'physical-scan-1');
    f.scan(o, f.pack.barcode, 'physical-scan-1');
    expect(pickingCounts(o).get(f.product.id)?.scanned).toBe(f.pack.qty);
    expect(() => f.op('order.pick', { orderId: o.id, stage: 'picked' })).toThrow(/сканером/);
    expect(() => f.scan(o, f.pack.barcode)).toThrow(/Лишний/);
    f.scan(o, f.product.packs[0].barcode);
    f.op('order.pick', { orderId: o.id, stage: 'picked' });
    const before = { ...f.row };
    f.op('order.ship', { orderId: o.id });
    expect(f.row.onHand).toBe(before.onHand - f.pack.qty - 1);
    expect(f.row.reserved).toBe(before.reserved - f.pack.qty - 1);
    expect(() => f.op('order.ship', { orderId: o.id })).toThrow();
    expect(f.row.onHand).toBe(before.onHand - f.pack.qty - 1);
  });

  it('checkboxes, stage changes and old picked status cannot bypass exact scans', () => {
    const f = fixture(), o = f.make(); f.reserve(o);
    f.op('order.pickProgress', { orderId: o.id, checked: [f.product.id] });
    expect(() => f.op('order.pick', { orderId: o.id, stage: 'picked' })).toThrow(/сканером/);
    o.pick = 'picked';
    expect(() => f.op('order.ship', { orderId: o.id })).toThrow(/сканером/);
    f.complete(o); // legacy picked order can be physically verified
  });

  it('partial shipment consumes verification once, requires reconfirmation, and reset retains scan IDs', () => {
    const f = fixture(), o = f.make(); f.reserve(o); f.complete(o);
    f.op('order.ship', { orderId: o.id, lines: [{ productId: f.product.id, qty: f.pack.qty }] });
    expect(o.ship).toBe('partial'); expect(o.pick).toBe('picking');
    expect(pickingCounts(o).get(f.product.id)).toEqual({ required: 1, scanned: 1 });
    expect(() => f.op('order.ship', { orderId: o.id })).toThrow(/не собран/);
    f.op('order.pickReset', { orderId: o.id });
    f.scan(o, f.product.packs[0].barcode, 'last');
    f.op('order.pickReset', { orderId: o.id });
    f.scan(o, f.product.packs[0].barcode, 'last');
    expect(pickingCounts(o).get(f.product.id)?.scanned).toBe(0);
    f.scan(o, f.product.packs[0].barcode, 'last-new');
    f.op('order.pick', { orderId: o.id, stage: 'picked' });
    f.op('order.ship', { orderId: o.id });
    expect(o.state).toBe('closed');
  });

  it('rejects barcode collisions without changing scans and cancellation releases remaining reservation only', () => {
    const f = fixture(), o = f.make(); f.reserve(o);
    const before = { ...f.row };
    const other = f.db.products.find(p => p.id !== f.product.id)!;
    other.packs[0].barcode = f.pack.barcode;
    expect(() => f.scan(o, f.pack.barcode)).toThrow(/неоднозначен/);
    expect(o.pickScans).toBeUndefined();
    f.op('order.cancel', { orderId: o.id });
    expect(f.row.onHand).toBe(before.onHand);
    expect(f.row.reserved).toBe(before.reserved - f.pack.qty - 1);
    expect(() => f.scan(o, f.product.packs[0].barcode)).toThrow(/подтверждённый/);
  });

  it('courier departure cannot bypass picking and cannot deduct twice', () => {
    const f = fixture(), o = f.make(); f.reserve(o);
    const courierId = f.db.employees.find(e => e.roles.includes('courier'))!.id;
    const deliveryId = f.op('delivery.create', { orderId: o.id, date: '2026-11-05', courierId }).id!;
    const before = { ...f.row };
    expect(() => f.op('delivery.start', { deliveryId })).toThrow(/не собран/);
    expect(f.row).toEqual(before);
    expect(f.db.deliveries.find(d => d.id === deliveryId)?.state).toBe('assigned');
    f.complete(o);
    f.op('delivery.start', { deliveryId });
    expect(f.row.onHand).toBe(before.onHand - f.pack.qty - 1);
    expect(() => f.op('delivery.start', { deliveryId })).toThrow();
    expect(f.row.onHand).toBe(before.onHand - f.pack.qty - 1);
  });

  it('unpaid historic reservations require actual payment before new shipment', () => {
    const f = fixture(), o = f.make();
    const actorId = f.db.employees.find(e => e.roles.includes('owner'))!.id;
    applyOp(f.db, 'order.confirm', { orderId: o.id }, { actorId, at: '2026-11-05T15:00', legacyReplay: true });
    f.complete(o);
    expect(() => f.op('order.ship', { orderId: o.id })).toThrow(/оплат/);
    f.pay(o);
    f.op('order.ship', { orderId: o.id });
    expect(o.state).toBe('closed');
  });
});
