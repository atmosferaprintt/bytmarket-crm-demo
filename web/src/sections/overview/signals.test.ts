import { beforeAll, expect, it } from 'vitest';
import { generate } from '../../data/generate';
import type { DB } from '../../data/types';
import { computeSignals } from './signals';

let base: DB;
beforeAll(() => { base = generate(); });
it('notifies below configured minimum using available stock even without sales history', () => {
  const db = structuredClone(base);
  const product = db.products[0];
  db.products = [{ ...product, minStock: 50, active: true }];
  db.orders = []; db.receipts = []; db.returns = []; db.movements = []; db.purchases = [];
  db.stock = [{ productId: product.id, location: 'warehouse', onHand: 60, reserved: 11 }];
  db.meta.version++;
  const find = () => computeSignals(db).find(s => s.id === `stock_low:${product.id}`);
  expect(find()?.reason).toContain('49');
  db.stock[0].reserved = 10;
  db.meta.version++;
  expect(find()).toBeUndefined();
  db.products[0].minStock = 70;
  db.meta.version++;
  expect(find()?.reason).toContain('70');
});
