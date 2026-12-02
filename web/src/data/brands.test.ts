import { it, expect } from 'vitest';
import { brandFromName, fillCatalogBrands } from './brands';
import { emptyBusiness } from '../../../server/core';
import { applyOp } from './ops';
it('recognizes explicit names and rejects partial or ambiguous names', () => {
 expect(brandFromName('АВС 3кг Колор')).toBe('ABC');
 expect(brandFromName('Т/бумага ПАПИЯ 4шт')).toBe('Papia');
 expect(brandFromName('Коттолина в/диски')).toBe('Коттолина');
 expect(brandFromName('Шампунь с молоком')).toBeUndefined();
 expect(brandFromName('АВС или Бимакс')).toBeUndefined();
});
it('changes only missing brands, preserves inventory and is repeatable', () => {
 const db=emptyBusiness('2026-12-02'),ctx={actorId:'owner',at:'2026-12-02T12:00'};
 for(const [i,name] of ['АВС порошок','ПАПИЯ бумага','Шампунь без названия'].entries()) applyOp(db,'catalog.import',{priceMode:'purchase',rows:[{name,brand:'Без бренда',category:'Прочее',box:1,barcode:'',sku:'test-'+i,source:{key:'brands:'+i,file:'test',row:i+1,date:'2026-12-02',supplier:'test',price:null}}]},ctx);
 const before=structuredClone(db);
 fillCatalogBrands(db,{},ctx);
 expect(db.products.map(p=>db.brands.find(b=>b.id===p.brandId)?.name)).toEqual(['ABC','Papia','Без бренда']);
 expect(db.stock).toEqual(before.stock);
 expect(db.products.map(({brandId,...p})=>p)).toEqual(before.products.map(({brandId,...p})=>p));
 const once=structuredClone(db);fillCatalogBrands(db,{},ctx);expect(db).toEqual(once);
});