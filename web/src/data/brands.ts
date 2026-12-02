import type { DB } from './types';
import type { OpCtx, OpResult } from './opkit';
import { audit, nextId, requireRole } from './opkit';

// Only explicit brand names in the supplied catalog; do not infer brands from product types.
const aliases: Record<string, string[]> = {
  "ABC": [
    "авс",
    "abc"
  ],
  "Vanish": [
    "ваниш",
    "vanish"
  ],
  "Calgon": [
    "калгон"
  ],
  "Cillit": [
    "силлит"
  ],
  "Tiret": [
    "тирет"
  ],
  "Finish": [
    "финиш"
  ],
  "Моё солнышко": [
    "мое солнышко"
  ],
  "EVO": [
    "эво"
  ],
  "Босс": [
    "босс"
  ],
  "Санокс": [
    "санокс"
  ],
  "Mosquitall": [
    "москитол"
  ],
  "Арвалюкс": [
    "арвалюкс"
  ],
  "АРВА": [
    "арва"
  ],
  "АВЕ": [
    "аве"
  ],
  "Papia": [
    "папия",
    "papia"
  ],
  "Принцесса": [
    "принцесса"
  ],
  "Фрутомонстры": [
    "фрутомонстры"
  ],
  "Biomed": [
    "биомед"
  ],
  "Nivea": [
    "нивея"
  ],
  "Веста": [
    "веста"
  ],
  "Arko": [
    "арко"
  ],
  "Duru": [
    "дуру"
  ],
  "Fax": [
    "факс"
  ],
  "Bella": [
    "белла"
  ],
  "Discreet": [
    "дискрит"
  ],
  "Libresse": [
    "либресс"
  ],
  "Tampax": [
    "тампах"
  ],
  "Kotex": [
    "котекс"
  ],
  "Colgate": [
    "колгейт",
    "колгей"
  ],
  "Oral-B": [
    "орал_би"
  ],
  "Palette": [
    "палет"
  ],
  "Elseve": [
    "эльсев"
  ],
  "Safeguard": [
    "сефгард"
  ],
  "Сарма": [
    "сарма"
  ],
  "Ушастый нянь": [
    "ушастый нянь"
  ],
  "AOS": [
    "аос"
  ],
  "BiMAX": [
    "бимакс"
  ],
  "Биолан": [
    "биолан"
  ],
  "Sorti": [
    "сорти"
  ],
  "Окиши": [
    "окиши"
  ],
  "Glade": [
    "глейд"
  ],
  "Chirton": [
    "чиртон"
  ],
  "Чистин": [
    "чистин"
  ],
  "Pampers": [
    "памперс"
  ],
  "Подсолнух": [
    "подсолнух"
  ],
  "Zewa": [
    "зева"
  ],
  "Dosia": [
    "дося"
  ],
  "Peros": [
    "перос"
  ],
  "Persil": [
    "персил"
  ],
  "Pril": [
    "прил"
  ],
  "PresiDENT": [
    "президент"
  ],
  "Ariel": [
    "ариель"
  ],
  "Gillette": [
    "жилет",
    "жилет2"
  ],
  "Mr. Proper": [
    "мистер пропер"
  ],
  "Миф": [
    "миф"
  ],
  "Naturella": [
    "натурелла"
  ],
  "Always": [
    "олвейс"
  ],
  "Pantene": [
    "пантин"
  ],
  "Tide": [
    "тайд"
  ],
  "Head & Shoulders": [
    "хеден шолдерс"
  ],
  "R.O.C.S.": [
    "рокс"
  ],
  "Котто": [
    "котто"
  ],
  "Коттолина": [
    "коттолина"
  ],
  "Чайка": [
    "чайка"
  ],
  "SPLAT": [
    "сплат"
  ],
  "Bref": [
    "бреф"
  ],
  "Мистер Чистер": [
    "мистер чистер"
  ],
  "Туалетный утёнок": [
    "утенок"
  ],
  "Help": [
    "хелп"
  ],
  "Vatika": [
    "ватика"
  ],
  "Old Spice": [
    "олд спайс"
  ],
  "Timotei": [
    "тимотей"
  ],
  "Axe": [
    "акс"
  ],
  "Dove": [
    "дав"
  ],
  "Domestos": [
    "доместос"
  ],
  "Camay": [
    "камей"
  ],
  "Clear": [
    "клеар"
  ],
  "Rexona": [
    "рексона"
  ],
  "Cif": [
    "сиф"
  ],
  "Чёрный жемчуг": [
    "черный жемчуг"
  ]
};
const normalize = (s: string) => s.toLocaleLowerCase('ru').replace(/ё/g, 'е');
export function brandFromName(name: string): string | undefined {
  const n = normalize(name);
  const matches = Object.entries(aliases).filter(([, names]) => names.some(alias => new RegExp('(^|[^\\p{L}\\p{N}])' + alias + '(?=$|[^\\p{L}\\p{N}])', 'u').test(n)));
  return matches.length === 1 ? matches[0][0] : undefined;
}
export function fillCatalogBrands(db: DB, _payload: unknown, ctx: OpCtx): OpResult {
  requireRole(db, ctx, [], 'Заполнение брендов');
  let count = 0;
  for (const p of db.products) {
    const current = db.brands.find(b => b.id === p.brandId);
    if (current && normalize(current.name) !== 'без бренда') continue;
    const name = brandFromName(p.name);
    if (!name) continue;
    let brand = db.brands.find(b => normalize(b.name) === normalize(name));
    if (!brand) { brand = { id: nextId(db, 'brand', 'brand-'), name }; db.brands.push(brand); }
    p.brandId = brand.id;
    count++;
  }
  if (count) audit(db, ctx, 'settings', 'catalog-brands', 'Заполнены бренды по названиям товаров: ' + count);
  return {};
}
