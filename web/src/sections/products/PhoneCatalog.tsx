/* Каталог на телефоне (представитель): карточки вместо таблицы, поиск сверху, категории таблетками. */
import { useMemo, useState } from 'react';
import { Tag } from 'lucide-react';
import { useDB, useDBVersion } from '../../data/store';
import { useSession } from '../../roles/session';
import { PageHeader } from '../../shell/PageHeader';
import { useOpenEntity } from '../../shell/entities';
import { Button, EmptyState, SearchInput, Select, cx, fmt } from '../../ui';
import { catalogMode, catalogRows, priceOf, promoFor, type CatalogRow } from './lib';
import { PromoChip, PromoPriceChip, Qty } from './bits';
import { ProductPhoto } from '../../shell/ProductPhoto';

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
const PAGE = 30;

export default function PhoneCatalog() {
  const db = useDB();
  const version = useDBVersion();
  const { role } = useSession();
  const open = useOpenEntity();
  const mode = catalogMode(role);
  const [q, setQ] = useState('');
  const [brand, setBrand] = useState('');
  const [pill, setPill] = useState<string>('all');
  const [limit, setLimit] = useState(PAGE);

  const all = useMemo(() => catalogRows(db).filter((r) => mode === 'full' || r.p.active), [db, version, mode]);
  const brands = useMemo(() => db.brands.map(b => ({ value: b.id, label: `${b.name} (${all.filter(r => r.p.brandId === b.id).length})` })).filter(b => all.some(r => r.p.brandId === b.value)).sort((a,b) => a.label.localeCompare(b.label, 'ru')), [db, version, all]);
  const cats = useMemo(() => db.categories.filter((c) => !c.parentId).sort((a, b) => a.name.localeCompare(b.name, 'ru')), [db, version]);
  // акция — только та, что правда меняет цену этой роли
  const promoOf = (r: CatalogRow) => promoFor(r, mode);

  const list = useMemo(() => {
    const tokens = norm(q.trim()).split(/\s+/).filter(Boolean);
    return all.filter((r) => {
      if (brand && r.p.brandId !== brand) return false;
      if (pill === 'promo' && !promoOf(r)) return false;
      if (pill !== 'all' && pill !== 'promo' && r.topCategoryId !== pill) return false;
      if (!tokens.length) return true;
      const s = norm(r.search);
      return tokens.every((t) => s.includes(t));
    });
  }, [all, q, pill, mode, brand]);

  const pills = [{ id: 'all', name: 'Все' }, { id: 'promo', name: 'Акции' }, ...cats.map((c) => ({ id: c.id, name: c.name }))];

  return (
    <>
      <PageHeader section="products" />
      <div className="prd-m-top">
        <SearchInput
          size="lg"
          value={q}
          onChange={(v) => {
            setQ(v);
            setLimit(PAGE);
          }}
          placeholder="Товар, бренд или штрихкод"
        />
        <Select aria-label="Бренд" placeholder="Все бренды" options={brands} value={brand} onChange={e => { setBrand(e.target.value); setLimit(PAGE); }} />
        <div className="prd-m-pills" role="radiogroup" aria-label="Категория" data-hint="products.m-pills">
          {pills.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={pill === p.id}
              className={cx('prd-m-pill', pill === p.id && 'is-active')}
              onClick={() => {
                setPill(p.id);
                setLimit(PAGE);
              }}
            >
              {p.id === 'promo' ? <Tag /> : null}
              {p.name}
            </button>
          ))}
        </div>
      </div>
      {list.length ? (
        <div className="prd-m-list">
          {list.slice(0, limit).map((r) => (
            <ProductCard key={r.p.id} row={r} mode={mode} promo={promoOf(r)} onOpen={() => open('product', r.p.id)} />
          ))}
          {list.length > limit ? (
            <Button size="lg" block onClick={() => setLimit((l) => l + PAGE)}>
              Показать ещё {fmt.num(Math.min(PAGE, list.length - limit))} (осталось {fmt.num(list.length - limit)})
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="card">
          <EmptyState title="Ничего не нашли">Проверьте название, бренд или категорию</EmptyState>
        </div>
      )}
    </>
  );
}

function ProductCard({ row, mode, promo, onOpen }: { row: CatalogRow; mode: ReturnType<typeof catalogMode>; promo: CatalogRow['promo']; onOpen: () => void }) {
  const p = row.p;
  const sales = mode === 'sales';
  const info = priceOf(row, mode);
  const discounted = !!promo && info.price < info.base;
  return (
    <button type="button" className="card prd-m-card" onClick={onOpen} data-hint="products.m-card">
      <div className="prd-m-head">
        <ProductPhoto product={p} size={64} />
        <div className="col" style={{ gap: 6, minWidth: 0 }}>
          <div className="prd-m-name">{p.name}</div>
          <div className="prd-m-meta">
            <span>{p.sku}</span>
            <span>{row.packs}</span>
          </div>
        </div>
      </div>
      <div className={sales ? 'prd-m-bottom is-two' : 'prd-m-bottom'}>
        <div className="prd-m-col">
          <span className="prd-m-label">{sales ? 'Цена для опта' : 'Цена'}</span>
          <span className="prd-m-price">
            {fmt.price(info.price)}
            {discounted ? <s className="prd-old">{fmt.price(info.base)}</s> : null}
          </span>
        </div>
        {sales ? (
          <div className="prd-m-col is-right">
            {/* то же число, что берёт заявка: склад минус резерв */}
            <span className="prd-m-label">Можно заказать</span>
            <span className="prd-m-avail">
              <Qty v={row.whAvailable} />
            </span>
          </div>
        ) : (
          <>
            <div className="prd-m-col is-right">
              <span className="prd-m-label">В магазине</span>
              <span className="prd-m-avail">
                <Qty v={row.stock.shop.available} />
              </span>
            </div>
            <div className="prd-m-col is-right">
              <span className="prd-m-label">На складе</span>
              <span className="prd-m-avail">
                <Qty v={row.stock.warehouse.available} />
              </span>
            </div>
          </>
        )}
      </div>
      {promo ? (
        <div className="prd-m-promo">
          {sales ? <PromoPriceChip info={info} /> : <PromoChip promo={promo} />}
          <span className="muted t-12">до {fmt.date(promo.end)}</span>
        </div>
      ) : null}
    </button>
  );
}
