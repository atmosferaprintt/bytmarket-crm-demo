import { productBarcodes } from './barcodes';
import type { DB, Product } from './types';
import type { OpCtx, OpResult } from './opkit';
import { arr, audit, fail, nextId, obj, requireRole, text } from './opkit';
import { isProductBarcode } from './codes';

/** Import on a detached database: either the entire catalog is accepted or nothing changes. */
export function importCatalog(db: DB, payload: unknown, ctx: OpCtx, create: (db: DB, payload: Partial<Product>, ctx: OpCtx) => OpResult): OpResult {
  requireRole(db, ctx, [], 'Импорт каталога');
  const p = obj(payload);
  if (p.priceMode !== 'purchase' && p.priceMode !== 'sale') fail('Укажите назначение цен: закупка или продажа');
  const rows = arr(p.rows, 'Товары', 1, 1500);
  const draft = structuredClone(db);
  const imported = new Set(draft.products.flatMap(x => (x.catalogSources ?? []).map(s => s.key)));
  const byCode = new Map(draft.products.flatMap(x => productBarcodes(x).map(k => [k.code, x] as const)));
  const newIds = new Set<string>();
  let added = 0, linked = 0, skipped = 0;
  for (const value of rows) {
    const r = obj(value), s = obj(r.source);
    const key = text(s.key, 'Идентификатор строки');
    if (key.length > 160) fail('Слишком длинный идентификатор строки');
    if (imported.has(key)) { skipped++; continue; }
    const name = text(r.name, 'Название товара');
    const barcode = text(r.barcode, 'Штрихкод', false);
    if (barcode && !isProductBarcode(barcode)) fail(`Проверьте штрихкод: ${name}`);
    const box = Number(r.box ?? 1);
    if (!Number.isSafeInteger(box) || box < 1 || box > 100000) fail(`Проверьте количество в коробке: ${name}`);
    const price = s.price === null ? null : Number(s.price);
    if (price !== null && (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(Math.round(price * 100)) || Math.abs(price * 100 - Math.round(price * 100)) > 0.00001)) fail(`Проверьте цену: ${name}`);
    const date = text(s.date, 'Дата источника');
    if (!/^\d{4}-\d{2}(?:-\d{2})?$/.test(date)) fail('Неверная дата источника');
    const source = { key, file: text(s.file, 'Файл'), row: Number(s.row), date, supplier: text(s.supplier, 'Источник'), price, priceKind: s.priceKind === 'reference' ? 'reference' as const : p.priceMode as 'purchase' | 'sale', originalBarcode: text(s.originalBarcode, 'Исходный код', false), availability: text(s.availability, 'Наличие в источнике', false), note: text(s.note, 'Примечание', false), box };
    if (!Number.isSafeInteger(source.row) || source.row < 1) fail('Неверный номер строки');
    let product = barcode ? byCode.get(barcode) : undefined;
    if (product) {
      product.catalogSources = [...(product.catalogSources ?? []), source];
      // Only products created by this request may receive the newer offer automatically.
      const previous = product.catalogSources.filter(x => x.key !== key && x.priceKind !== 'reference').sort((a,b) => b.date.localeCompare(a.date))[0];
      if (newIds.has(product.id) && source.priceKind !== 'reference' && price !== null && (!previous || source.date >= previous.date)) {
        if (p.priceMode === 'purchase') product.cost = price;
        else { product.retailPrice = price; product.wholesalePrice = price; }
      }
      linked++;
    } else {
      const brandName = text(r.brand, 'Бренд');
      const categoryName = text(r.category, 'Категория');
      let brand = draft.brands.find(x => x.name.toLocaleLowerCase('ru') === brandName.toLocaleLowerCase('ru'));
      if (!brand) { brand = { id: nextId(draft, 'brand', 'import-brand-'), name: brandName }; draft.brands.push(brand); }
      let category = draft.categories.find(x => x.name.toLocaleLowerCase('ru') === categoryName.toLocaleLowerCase('ru'));
      if (!category) { category = { id: nextId(draft, 'category', 'import-category-'), name: categoryName, parentId: null }; draft.categories.push(category); }
      const isSale = p.priceMode === 'sale' && source.priceKind !== 'reference' && price !== null;
      const result = create(draft, { name, sku: text(r.sku, 'Артикул'), brandId: brand.id, categoryId: category.id, active: isSale, retailPrice: isSale ? price! : 0, wholesalePrice: isSale ? price! : 0, cost: p.priceMode === 'purchase' && source.priceKind !== 'reference' ? price : null, volume: text(r.volume, 'Объём', false) || null, packs: [{ key: 'pcs', name: 'шт', qty: 1, barcode }, ...(box > 1 ? [{ key: 'box' as const, name: `коробка ${box} шт`, qty: box, barcode: '' }] : [])] }, ctx);
      product = draft.products.find(x => x.id === result.id)!;
      product.catalogSources = [source];
      newIds.add(product.id);
      for (const entry of productBarcodes(product)) byCode.set(entry.code, product);
      added++;
    }
    imported.add(key);
  }
  audit(draft, ctx, 'settings', 'catalog-import', `Импорт каталога: добавлено ${added}, объединено по штрихкоду ${linked}, ранее загружено ${skipped}. Остатки не изменены`);
  Object.assign(db, draft);
  return { info: `Добавлено ${added}, объединено ${linked}, уже загружено ${skipped}. Остатки не изменены` };
}
