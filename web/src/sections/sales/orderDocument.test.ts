import { describe,it,expect } from 'vitest';
import { generate } from '../../data/generate';
import { orderDocument } from './orderDocument';
describe('документы заказа',()=>{
 it('считает по штукам и сохранённой цене, не меняет заказ и не раскрывает себестоимость',()=>{
 const db=generate(),o=db.orders[0];o.lines=[{...o.lines[0],qty:36,packSize:12,packQty:3,price:100,shipped:0,cost:70}];
 const before=JSON.stringify(o);const d=orderDocument(db,o,'invoice');expect(d.total).toBe(3600);expect(d.rows[0].qty).toBe(36);expect(d.rows[0]).not.toHaveProperty('cost');expect(JSON.stringify(o)).toBe(before);
 });
 it('накладная до выдачи содержит заказ, после частичной выдачи только выданное',()=>{
 const db=generate(),o=db.orders[0];o.lines=[{...o.lines[0],qty:36,packSize:12,price:100,shipped:0}];
 expect(orderDocument(db,o,'waybill').planned).toBe(true);o.lines[0].shipped=12;const d=orderDocument(db,o,'waybill');expect(d.total).toBe(1200);expect(d.rows[0].qty).toBe(12);expect(d.planned).toBe(false);
 });
 it('не дописывает неполные банковские реквизиты и предупреждает',()=>{
 const db=generate();db.settings.company.correspondentAccount='1234567890123456';const d=orderDocument(db,db.orders[0],'invoice');expect(d.company.correspondentAccount).toBe('1234567890123456');expect(d.warnings.join(' ')).toContain('не 20 цифр');
 });
});
