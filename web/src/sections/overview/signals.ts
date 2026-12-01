/* «Требует внимания»: объяснимые сигналы по §13. Каждый — что случилось, подтверждающие цифры,
   ответственный сотрудник и одно действие. Чистый расчёт без React:
   computeSignals(db) — все сигналы; signalsForRole — что видит роль; arrangeSignals — главное на виду, однотипное мелкое — группами. */
import type { DB, ID, ISODate, RoleKey, TaskKind, TaskLink } from '../../data/types';
import type { EntityType } from '../../shell/entities';
import { clientBalances, courierCash, indexes, shiftSummary, stockIndex } from '../../data/selectors';
import { diffDays, plusDays } from '../../data/dates';
import { isBelowMin, MISSED_ORDER_FACTOR, URGENT_OVERDUE_DAYS } from '../../data/thresholds';
import {
  DEAD_DAYS,
  delayedOrders,
  demandIndex,
  fmtDay,
  isDead,
  isShortage,
  lastSaleIndex,
  memoDB,
  nowAt,
  outDays,
  saleFacts,
  supplierWeek,
  topCategoryId,
  emptyAgg,
  addFact,
  marginOf,
  type Agg,
} from './analytics';

export type SignalKind =
  | 'approve'
  | 'stock_low'
  | 'dead_stock'
  | 'overdue'
  | 'missed_order'
  | 'margin_drop'
  | 'order_delay'
  | 'reconcile'
  | 'receiving'
  | 'payment'
  | 'unknown_payment'
  | 'supplier';

/** Виды сигналов: подпись фильтра и подсказка, что внутри. */
export const SIGNAL_KINDS: { key: SignalKind; label: string; hint: string }[] = [
  { key: 'approve', label: 'Ждёт вашего решения', hint: 'Сотрудник запросил ваше согласие: заказ сверх условий клиента' },
  { key: 'overdue', label: 'Просрочка оплаты', hint: 'Покупатели не оплатили в срок' },
  { key: 'payment', label: 'Ждут подтверждения', hint: 'Переводы покупателей: долг уменьшится после проверки по выписке банка' },
  { key: 'unknown_payment', label: 'Не опознаны', hint: 'Деньги пришли на счёт, но плательщик не ясен' },
  { key: 'supplier', label: 'Оплата поставщику', hint: 'Наши платежи поставщикам: просроченные и до воскресенья' },
  { key: 'reconcile', label: 'Деньги курьеров и кассы', hint: 'Курьер не сдал наличные, в кассе не сошлось при закрытии смены' },
  { key: 'order_delay', label: 'Задержка заказа', hint: 'Заказ не собран, не отгружен или доставка опаздывает' },
  { key: 'receiving', label: 'Расхождения при приёмке', hint: 'Поставщик привёз не столько, сколько заказали, или с браком' },
  { key: 'stock_low', label: 'Заканчивается', hint: 'Доступный остаток ниже минимума или товар закончится до поставки' },
  { key: 'missed_order', label: 'Пропустил заказ', hint: 'Постоянный клиент не заказал в привычный срок' },
  { key: 'margin_drop', label: 'Маржа', hint: 'Категории, где маржа упала к прошлому периоду' },
  { key: 'dead_stock', label: 'Без движения', hint: `Товары без продаж ${DEAD_DAYS} дней и дольше` },
];

/** Окно, которое сигнал открывает сразу: опознать платёж, проверить перевод, оплатить поставщику, принять деньги у курьера. */
export type SignalModal =
  | { kind: 'identify'; paymentId: ID }
  | { kind: 'confirm'; paymentId: ID }
  | { kind: 'supplier'; supplierId: ID; amount: number }
  | { kind: 'handin'; courierId: ID };

export type SignalAction =
  | { type: 'open'; entity: EntityType; id: ID; label: string }
  | { type: 'go'; to: string; label: string; fallback: SignalAction }
  | { type: 'task'; link: TaskLink | null; title: string; assigneeId: ID | null; label: string; kind?: TaskKind }
  /** окно действия; roles — кому оно по делу (остальным — запасной вариант) */
  | { type: 'modal'; modal: SignalModal; label: string; roles?: RoleKey[]; fallback: SignalAction };

export interface SignalFact {
  label: string;
  value: string;
  tone?: 'bad' | 'warn' | 'ok';
}

export interface Signal {
  id: string; // устойчивый: вид + запись
  kind: SignalKind;
  severity: 'high' | 'medium' | 'low';
  title: string;
  reason: string; // пусто, если заголовок и цифры уже всё говорят
  facts: SignalFact[];
  amount: number; // сколько денег за этим стоит, ₽ — для порядка
  responsibleId: ID | null;
  action: SignalAction;
  subject: { type: EntityType; id: ID } | null; // запись, к которой относится сигнал
  date: ISODate; // когда возник
  money: boolean; // денежный сигнал: его видит бухгалтер
  tag?: 'pending' | 'unidentified'; // для платежей: ждёт подтверждения или не опознан
  count?: number; // сколько случаев за сигналом (сводный «ещё N товаров»), по умолчанию 1
  members?: Signal[]; // для группы однотипных: что внутри
  /** запись, по которой ставят задачу: по ней видно «Поручено: Аминат Р., сегодня» */
  taskLink?: TaskLink;
  /** клиент, которому можно напомнить об оплате в WhatsApp */
  remindClientId?: ID;
}

const SEV: Record<Signal['severity'], number> = { high: 0, medium: 1, low: 2 };
/** Сигналы на сумму меньше этой — мелкие. */
export const SMALL_AMOUNT = 3000;

/* ---------- форматы (как в ui/format, но без React) ---------- */
const NB = '\u00a0'; // неразрывный пробел: «312 862 ₽» не переносится по частям
const THIN = '\u00a0';
const grp = (v: number) => (v < 0 ? '−' : '') + String(Math.abs(Math.round(v))).replace(/\B(?=(\d{3})+(?!\d))/g, THIN);
const rub = (v: number) => grp(v) + NB + '₽';
const pcs = (v: number) => grp(v) + NB + 'шт';
const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
};
const cnt = (n: number, one: string, few: string, many: string) => `${grp(n)}${NB}${plural(n, one, few, many)}`;
const days = (n: number) => `${n}${NB}${plural(n, 'день', 'дня', 'дней')}`;
const pct1 = (v: number) => String(Math.round(v * 10) / 10).replace('.', ',') + NB + '%';
const signed = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + pct1(Math.abs(v));
const pp = (v: number) => (v > 0 ? '+' : v < 0 ? '−' : '') + String(Math.round(Math.abs(v) * 10) / 10).replace('.', ',') + NB + 'п.' + NB + 'п.';
const perDay = (v: number) => (v >= 10 ? grp(v) : String(Math.round(v * 10) / 10).replace('.', ','));
const when = (iso: string, today: ISODate) => {
  const a = diffDays(iso.slice(0, 10), today);
  return a === 0 ? 'сегодня' : a === 1 ? 'вчера' : fmtDay(iso);
};

/** «ООО «ТД Южный двор»» → «ТД Южный двор»; ИП и прочее — как есть. */
function supplierRef(name: string | undefined): string {
  if (!name) return 'без названия';
  const m = name.match(/^(?:ООО|ОАО|ЗАО|АО|ПАО)\s+(«[^«»]+»)$/);
  return m ? m[1] : name;
}

function shortName(name: string): string {
  return name.length > 54 ? name.slice(0, 52).trimEnd() + '…' : name;
}

/* ---------- кто отвечает ---------- */
function people(db: DB) {
  return memoDB(db, 'sig-people', () => {
    const by = (r: string) => db.employees.find((e) => e.active && e.roles.includes(r as never))?.id ?? db.employees.find((e) => e.roles.includes(r as never))?.id ?? null;
    const authored = new Map<ID, number>();
    const wh = new Set(db.employees.filter((e) => e.roles.includes('warehouse')).map((e) => e.id));
    for (const pu of db.purchases) if (wh.has(pu.authorId)) authored.set(pu.authorId, (authored.get(pu.authorId) ?? 0) + 1);
    let buyer = by('warehouse');
    let best = -1;
    for (const [id, n] of authored) if (n > best) ((best = n), (buyer = id));
    return { owner: by('owner'), accountant: by('accountant'), dispatcher: by('dispatcher'), buyer };
  });
}

/* ---------- расчёт ---------- */

export function computeSignals(db: DB, today: ISODate = db.meta.today, now: string = nowAt()): Signal[] {
  return memoDB(db, `signals|${today}|${now}`, () => {
    const out: Signal[] = [];
    approveSignals(db, out);
    stockSignals(db, today, out);
    deadStockSignals(db, today, out);
    overdueSignals(db, today, out);
    missedOrderSignals(db, today, out);
    marginSignals(db, today, out);
    delaySignals(db, now, out);
    reconcileSignals(db, today, out);
    paymentSignals(db, today, out);
    supplierSignals(db, today, out);
    out.sort(bySeverity);
    return out;
  });
}

/** «Ждёт вашего решения» — всегда первым, дальше по важности и сумме. */
const bySeverity = (a: Signal, b: Signal) => (a.kind === 'approve' ? 0 : 1) - (b.kind === 'approve' ? 0 : 1) || SEV[a.severity] - SEV[b.severity] || b.amount - a.amount;

/** Владельцу: сотрудник запросил согласие на заказ (задача «согласовать заказ»). Решается в карточке заказа:
    подтвердить или отменить — задача закроется сама. */
function approveSignals(db: DB, out: Signal[]) {
  const ix = indexes(db);
  const owners = new Set(db.employees.filter((e) => e.roles.includes('owner')).map((e) => e.id));
  const bal = clientBalances(db);
  for (const t of db.tasks) {
    if (t.state !== 'open' || t.kind !== 'approve_order' || !owners.has(t.assigneeId) || t.link?.type !== 'order') continue;
    const o = ix.orders.get(t.link.id);
    if (!o || o.state === 'cancelled') continue;
    const c = ix.clients.get(o.clientId);
    const b = bal.get(o.clientId);
    const author = t.authorId !== t.assigneeId ? ix.employees.get(t.authorId) : undefined;
    const facts: SignalFact[] = [
      { label: 'Клиент', value: c?.name ?? '—' },
      { label: 'Сумма заказа', value: rub(o.total) },
    ];
    if (b && b.overdue > 0) facts.push({ label: 'Просрочено', value: `${rub(b.overdue)}, ${days(b.maxOverdueDays)}`, tone: 'bad' });
    if (b && b.creditLimit > 0) facts.push({ label: 'Остаток лимита', value: rub(b.creditLeft), tone: b.creditLeft < o.total ? 'bad' : undefined });
    out.push({
      id: 'approve:' + t.id,
      kind: 'approve',
      severity: 'high',
      title: `Заказ ${N(o.number)} ждёт вашего решения`,
      reason: `${author ? `${author.name} просит согласовать` : 'Нужно согласовать'}${b && b.overdue > 0 ? ': у клиента просрочка оплаты' : ''}. Подтвердите или отмените заказ в его карточке`,
      facts,
      amount: o.total,
      responsibleId: author?.id ?? null,
      action: { type: 'open', entity: 'order', id: o.id, label: 'Решить' },
      subject: { type: 'order', id: o.id },
      date: t.createdAt.slice(0, 10),
      money: false,
    });
  }
}

function stockSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const { buyer } = people(db);
  const list = [...demandIndex(db).values()].filter((d) => { const p = ix.products.get(d.productId); return p?.active && (isBelowMin(d.available, p.minStock) || isShortage(d)); }).sort((a, b) => b.revenue30 - a.revenue30);
  for (const d of list) {
    const p = ix.products.get(d.productId)!;
    const belowMin = isBelowMin(d.available, p.minStock);
    const cover = d.cover === null ? 0 : Math.floor(d.cover);
    const none = d.available <= 0;
    const atRisk = Math.round(d.daily * p.retailPrice * Math.max(1, d.leadDays + 2 - cover));
    const facts: SignalFact[] = [
      { label: 'Продано за 30 дней', value: pcs(d.sold30) },
      { label: 'Доступно', value: pcs(d.available), tone: none ? 'bad' : undefined },
      { label: 'Ожидается', value: pcs(d.expected) },
      ...(belowMin ? [{ label: 'Минимум', value: pcs(p.minStock) }] : []),
    ];
    // «хватит на меньше дня» рядом с «доступно 0» — повтор; показываем запас, только если товар есть
    if (!none && d.cover !== null) facts.push({ label: 'Хватит на', value: cover < 1 ? 'меньше дня' : days(cover), tone: 'warn' });
    out.push({
      id: 'stock_low:' + p.id,
      kind: 'stock_low',
      severity: (none && d.expected <= 0) || (d.cover !== null && cover < 2) ? 'high' : 'medium',
      title: none ? `${shortName(p.name)} закончился` : `${shortName(p.name)} заканчивается`,
      reason: belowMin ? `Доступно ${pcs(d.available)}, минимум ${pcs(p.minStock)}. Проверьте запас и запланируйте пополнение` : none
        ? `Ходовой товар, продавался по ${perDay(d.daily)} шт в день`
        : `Продаётся по ${perDay(d.daily)} шт в день, поставка идёт ${days(d.leadDays)} — ${cover <= d.leadDays ? 'закончится раньше, чем приедет' : `заказать нужно ${cover - d.leadDays <= 1 ? 'сегодня или завтра' : `в ближайшие ${days(cover - d.leadDays)}`}`}`,
      facts,
      amount: atRisk,
      responsibleId: buyer,
      action: { type: 'go', to: '/purchases/suggest', label: 'Заказать', fallback: { type: 'open', entity: 'product', id: p.id, label: 'Открыть' } },
      subject: { type: 'product', id: p.id },
      date: today,
      money: false,
      taskLink: { type: 'product', id: p.id },
    });
  }
}

function deadStockSignals(db: DB, today: ISODate, out: Signal[]) {
  const si = stockIndex(db);
  const last = lastSaleIndex(db);
  const border = plusDays(today, -DEAD_DAYS);
  const { owner } = people(db);
  const items: { id: ID; name: string; qty: number; value: number; last: ISODate | undefined }[] = [];
  for (const p of db.products) {
    const s = si.get(p.id);
    if (!s || s.total.onHand <= 0 || p.cost === null) continue;
    if (!isDead(p, last.get(p.id), border)) continue;
    const absent = outDays(db, p.id, border, today);
    if (absent > DEAD_DAYS / 2) continue; // товара почти не было — отсутствие продаж не говорит о спросе
    items.push({ id: p.id, name: p.name, qty: s.total.onHand, value: s.total.onHand * p.cost, last: last.get(p.id) });
  }
  items.sort((a, b) => b.value - a.value);
  const big = items.filter((x) => x.value >= 5000).slice(0, 6);
  for (const x of big) {
    const since = x.last ? diffDays(x.last, today) : null;
    out.push({
      id: 'dead_stock:' + x.id,
      kind: 'dead_stock',
      severity: x.value >= 20000 ? 'medium' : 'low',
      title: `${shortName(x.name)}: без продаж ${since !== null ? days(since) : 'с начала учёта'}`,
      reason: 'Товар всё это время был в наличии — дело не в остатке',
      facts: [
        { label: 'Остаток', value: pcs(x.qty) },
        { label: 'По себестоимости', value: rub(x.value), tone: 'warn' },
        { label: 'Последняя продажа', value: x.last ? fmtDay(x.last) : 'не было' },
      ],
      amount: Math.round(x.value),
      responsibleId: owner,
      action: { type: 'go', to: '/products/pricing', label: 'Акция', fallback: { type: 'open', entity: 'product', id: x.id, label: 'Открыть' } },
      subject: { type: 'product', id: x.id },
      date: today,
      money: false,
    });
  }
  const rest = items.filter((x) => !big.includes(x));
  if (rest.length) {
    const sum = rest.reduce((s, x) => s + x.value, 0);
    out.push({
      id: 'dead_stock:rest',
      kind: 'dead_stock',
      severity: 'low',
      title: `${cnt(rest.length, 'товар', 'товара', 'товаров')} без движения ${DEAD_DAYS} дней`,
      reason: 'Каждый меньше чем на 5 000 ₽. Список — в отчёте по товарам',
      facts: [{ label: 'По себестоимости', value: rub(sum) }],
      amount: Math.round(sum),
      responsibleId: owner,
      action: { type: 'go', to: '/reports?list=dead', label: 'Открыть отчёт', fallback: { type: 'task', link: null, title: 'Разобрать товары без движения', assigneeId: owner, label: 'Поручить' } },
      subject: null,
      date: today,
      money: false,
      count: rest.length,
    });
  }
}

function overdueSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const lastPay = memoDB(db, 'sig-lastpay', () => {
    const m = new Map<ID, string>();
    for (const p of db.payments) if (p.kind === 'client' && p.status === 'posted' && p.clientId) m.set(p.clientId, p.at > (m.get(p.clientId) ?? '') ? p.at : m.get(p.clientId)!);
    return m;
  });
  for (const [cid, b] of clientBalances(db)) {
    if (b.overdue <= 0) continue;
    const c = ix.clients.get(cid);
    if (!c) continue;
    const overLimit = b.creditLimit > 0 && b.debt > b.creditLimit;
    // меньше URGENT_OVERDUE_DAYS дней — ещё не «срочно», а «важно»
    const severity: Signal['severity'] =
      b.overdue < SMALL_AMOUNT ? 'low' : b.maxOverdueDays < URGENT_OVERDUE_DAYS ? 'medium' : b.overdue >= 20000 || b.maxOverdueDays >= 14 || overLimit ? 'high' : 'medium';
    const lp = lastPay.get(cid);
    const facts: SignalFact[] = [
      { label: 'Просрочено', value: rub(b.overdue), tone: 'bad' },
      { label: 'Весь долг', value: rub(b.debt) },
    ];
    if (b.creditLimit > 0) facts.push({ label: 'Лимит', value: rub(b.creditLimit), tone: overLimit ? 'bad' : undefined });
    facts.push({ label: 'Последняя оплата', value: lp ? fmtDay(lp) : 'не было' });
    out.push({
      id: 'overdue:' + cid,
      kind: 'overdue',
      severity,
      title: `${c.name}: просрочка ${days(b.maxOverdueDays)}`,
      reason: overLimit ? `Долг больше кредитного лимита на ${rub(b.debt - b.creditLimit)}` : '',
      facts,
      amount: b.overdue,
      responsibleId: c.ownerId,
      action: { type: 'task', link: { type: 'client', id: cid }, title: `Напомнить об оплате: ${c.name}, просрочено ${rub(b.overdue)}`, assigneeId: c.ownerId, label: 'Поручить', kind: 'remind_debt' },
      subject: { type: 'client', id: cid },
      date: today,
      money: true,
      taskLink: { type: 'client', id: cid },
      remindClientId: cid,
    });
  }
}

function missedOrderSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const open = new Set<ID>();
  for (const o of db.orders) if (o.state === 'request' || o.state === 'confirmed' || o.state === 'draft') open.add(o.clientId);
  const bal = clientBalances(db);
  for (const c of db.clients) {
    if (!c.active || !c.orderEveryDays || c.segment === 'retail' || open.has(c.id)) continue;
    const b = bal.get(c.id);
    if (!b?.lastOrderAt) continue;
    const since = diffDays(b.lastOrderAt.slice(0, 10), today);
    // то же правило, что в «Клиентах» и на рабочем столе менеджера (clients/lib → missedHabitualOrder)
    if (since <= c.orderEveryDays * MISSED_ORDER_FACTOR) continue;
    const owner = c.ownerId ? ix.employees.get(c.ownerId) : undefined;
    const isRep = !!owner?.roles.includes('rep');
    out.push({
      id: 'missed_order:' + c.id,
      kind: 'missed_order',
      severity: b.avgOrder >= SMALL_AMOUNT && since >= c.orderEveryDays * 2 ? 'medium' : 'low',
      title: `${c.name}: пропущен привычный заказ`,
      reason: `Заказывает раз в ${days(c.orderEveryDays)}, а с последнего заказа прошло ${days(since)}`,
      facts: [
        { label: 'Последний заказ', value: fmtDay(b.lastOrderAt), tone: 'warn' },
        { label: 'Средний заказ', value: rub(b.avgOrder) },
      ],
      amount: b.avgOrder,
      responsibleId: c.ownerId,
      action: {
        type: 'task',
        link: { type: 'client', id: c.id },
        title: isRep ? `Визит: ${c.name} давно не заказывал, узнать причину` : `Позвонить: ${c.name} давно не заказывал, предложить заказ`,
        assigneeId: c.ownerId,
        label: isRep ? 'Визит' : 'Позвонить',
      },
      subject: { type: 'client', id: c.id },
      date: today,
      money: false,
      taskLink: { type: 'client', id: c.id },
    });
  }
}

function marginSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const { owner } = people(db);
  const curFrom = plusDays(today, -29);
  const prevFrom = plusDays(today, -59);
  const prevTo = plusDays(today, -30);
  if (prevFrom < db.meta.startDate) return;
  const by = (facts: ReturnType<typeof saleFacts>) => {
    const m = new Map<ID, Agg & { promo: number; promoName: Map<ID, number> }>();
    for (const f of facts) {
      const p = ix.products.get(f.productId);
      if (!p) continue;
      const k = topCategoryId(db, p.categoryId);
      let a = m.get(k);
      if (!a) {
        a = { ...emptyAgg(), promo: 0, promoName: new Map() };
        m.set(k, a);
      }
      addFact(a, f);
      if (f.promoId) {
        a.promo += f.revenue;
        a.promoName.set(f.promoId, (a.promoName.get(f.promoId) ?? 0) + f.revenue);
      }
    }
    return m;
  };
  const cur = by(saleFacts(db, curFrom, today));
  const prev = by(saleFacts(db, prevFrom, prevTo));
  const promos = new Map(db.promos.map((p) => [p.id, p]));
  for (const [catId, a] of cur) {
    const b = prev.get(catId);
    if (!b || b.revenue < 20000) continue;
    const growth = ((a.revenue - b.revenue) / b.revenue) * 100;
    const ma = marginOf(a);
    const mb = marginOf(b);
    if (ma === null || mb === null) continue;
    const drop = ma - mb;
    if (growth < 5 || drop > -1.5) continue;
    const cat = ix.categories.get(catId);
    const promoShareCur = a.revenue > 0 ? a.promo / a.revenue : 0;
    const promoSharePrev = b.revenue > 0 ? b.promo / b.revenue : 0;
    const manualCur = a.revenue > 0 ? a.manualDiscount / a.revenue : 0;
    const manualPrev = b.revenue > 0 ? b.manualDiscount / b.revenue : 0;
    let reason: string;
    if (promoShareCur - promoSharePrev > 0.08) {
      const topPromo = [...a.promoName.entries()].sort((x, y) => y[1] - x[1])[0];
      const name = topPromo ? promos.get(topPromo[0])?.name : null;
      reason = `Продажи выросли за счёт акции${name ? ` «${name}»` : ''}: со скидкой продано ${Math.round(promoShareCur * 100)} % выручки, месяцем раньше — ${Math.round(promoSharePrev * 100)} %`;
    } else if (manualCur - manualPrev > 0.01) reason = 'Чаще дают ручную скидку: прибыль растёт медленнее выручки';
    else reason = 'Больше продают товаров с низкой наценкой: прибыль растёт медленнее выручки';
    const profitDelta = a.profit - b.profit;
    out.push({
      id: 'margin_drop:' + catId,
      kind: 'margin_drop',
      severity: profitDelta < 0 ? 'high' : 'medium',
      title: `${cat?.name ?? 'Категория'}: продажи ${signed(growth)}, маржа ${pp(drop)}`,
      reason,
      facts: [
        { label: 'Выручка за 30 дней', value: rub(a.revenue) },
        { label: 'Маржа', value: `${pct1(ma)}, было ${pct1(mb)}`, tone: 'bad' },
        { label: 'Прибыль', value: (profitDelta >= 0 ? '+' : '') + rub(profitDelta), tone: profitDelta < 0 ? 'bad' : undefined },
      ],
      amount: Math.round(Math.abs((drop / 100) * a.revenue)),
      responsibleId: owner,
      action: { type: 'go', to: `/reports?cat=${catId}`, label: 'Разобрать', fallback: { type: 'task', link: null, title: `Разобрать маржу: ${cat?.name ?? ''}`, assigneeId: owner, label: 'Поручить' } },
      subject: null,
      date: today,
      money: false,
    });
  }
}

const N = (n: number) => `№${NB}${n}`;
const DELAY_TITLE: Record<string, (n: number, days: number) => string> = {
  picking: (n) => `Заказ ${N(n)} задержан на сборке`,
  partial: (n) => `Заказ ${N(n)} отгружен частично`,
  not_shipped: (n) => `Заказ ${N(n)} собран, но не отгружен`,
  waiting_courier: (n) => `Заказ ${N(n)} ждёт курьера`,
  late: (n, d) => `Доставка заказа ${N(n)} опаздывает${d > 0 ? ` на ${days(d)}` : ''}`,
  failed: (n) => `Заказ ${N(n)} не доставлен`,
  rescheduled: (n) => `Доставка заказа ${N(n)} перенесена`,
};

function delaySignals(db: DB, now: string, out: Signal[]) {
  const ix = indexes(db);
  for (const d of delayedOrders(db, now)) {
    const o = d.order;
    const c = ix.clients.get(o.clientId);
    const severity: Signal['severity'] =
      d.kind === 'rescheduled'
        ? 'low'
        : d.kind === 'failed' || (d.kind === 'late' && (d.minutes ?? 0) >= 60) || (d.kind === 'not_shipped' && d.days >= 2) || (d.kind === 'partial' && d.days >= 2) || (d.kind === 'picking' && d.days >= 3)
          ? 'high'
          : 'medium';
    const viaDelivery = d.deliveryId && (d.kind === 'failed' || d.kind === 'late' || d.kind === 'waiting_courier' || d.kind === 'rescheduled');
    const facts: SignalFact[] = [
      { label: 'Клиент', value: c?.name ?? '—' },
      { label: 'Сумма', value: rub(o.total) },
    ];
    if (d.days > 0 && d.kind !== 'late') facts.push({ label: 'Ждёт', value: days(d.days), tone: 'warn' });
    out.push({
      id: 'order_delay:' + o.id,
      kind: 'order_delay',
      severity,
      title: DELAY_TITLE[d.kind](o.number, d.days),
      reason: d.reason,
      facts,
      amount: o.total,
      responsibleId: d.responsibleId,
      action: viaDelivery ? { type: 'open', entity: 'delivery', id: d.deliveryId!, label: 'Открыть' } : { type: 'open', entity: 'order', id: o.id, label: 'Открыть' },
      subject: { type: 'order', id: o.id },
      date: db.meta.today,
      money: false,
      taskLink: { type: 'order', id: o.id },
    });
  }
}

function reconcileSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const { dispatcher } = people(db);
  const border = plusDays(today, -14);
  // касса: недостача или излишек при закрытии смены
  for (const s of db.shifts) {
    if (!s.closedAt || s.closedAt.slice(0, 10) < border) continue;
    const sum = shiftSummary(db, s.id);
    if (sum.difference === null || Math.abs(sum.difference) < 50) continue;
    const short = sum.difference < 0;
    const diff = Math.abs(sum.difference);
    const date = s.openedAt.slice(0, 10);
    out.push({
      id: 'reconcile:shift:' + s.id,
      kind: 'reconcile',
      severity: diff >= 1000 ? 'high' : diff >= 200 ? 'medium' : 'low',
      title: `Касса ${fmtDay(date)}: ${short ? 'не хватает' : 'лишние'} ${rub(diff)}`,
      reason: '',
      facts: [
        { label: 'Смена', value: N(s.number) },
        { label: 'По чекам', value: rub(sum.expectedCash) },
        { label: 'Пересчитали', value: rub(sum.countedCash ?? 0), tone: short ? 'bad' : 'warn' },
      ],
      amount: diff,
      responsibleId: s.sellerId,
      action: {
        type: 'go',
        to: '/register/shift',
        label: 'Сверить',
        fallback: { type: 'task', link: null, title: `Разобрать расхождение смены №${NB}${s.number} за ${fmtDay(date)}`, assigneeId: s.sellerId, label: 'Поручить' },
      },
      subject: null,
      date,
      money: true,
    });
  }
  // курьер не сдал деньги
  for (const e of db.employees) {
    if (!e.roles.includes('courier')) continue;
    const cc = courierCash(db, e.id);
    if (cc.onHand <= 0) continue;
    const list = db.deliveries.filter((d) => d.courierId === e.id && d.collectedMethod === 'cash' && d.collected > 0 && !d.handedIn);
    const oldest = list.reduce((m, d) => (d.date < m ? d.date : m), today);
    if (oldest >= today) continue; // сегодняшние деньги сдаются вечером
    out.push({
      id: 'reconcile:courier:' + e.id,
      kind: 'reconcile',
      severity: cc.onHand >= 10000 || diffDays(oldest, today) >= 2 ? 'high' : 'medium',
      title: `${e.name} не сдал ${rub(cc.onHand)}`,
      reason: '',
      facts: [
        { label: 'Доставок', value: grp(list.length) },
        { label: 'Деньги на руках с', value: fmtDay(oldest), tone: 'warn' },
      ],
      amount: cc.onHand,
      responsibleId: e.id,
      // бухгалтер принимает деньги сразу; владельцу — сверка в доставке
      action: {
        type: 'modal',
        modal: { kind: 'handin', courierId: e.id },
        label: 'Принять',
        roles: ['accountant'],
        fallback: {
          type: 'go',
          to: '/delivery/cash',
          label: 'Сверить',
          fallback: { type: 'task', link: null, title: `Принять деньги у курьера: ${e.name}, ${rub(cc.onHand)}`, assigneeId: dispatcher, label: 'Поручить' },
        },
      },
      subject: null,
      date: oldest,
      money: true,
    });
  }
  // приёмка с расхождением — товарный сигнал, бухгалтеру не показываем
  for (const pu of db.purchases) {
    if (!pu.receivedAt || pu.receivedAt.slice(0, 10) < border) continue;
    let ordered = 0;
    let received = 0;
    let defect = 0;
    let value = 0;
    let reason: string | null = null;
    for (const l of pu.lines) {
      if (l.received === null) continue;
      ordered += l.qty;
      received += l.received;
      defect += l.defect;
      const diff = Math.abs(l.qty - l.received) + l.defect;
      value += diff * l.price;
      if ((l.received !== l.qty || l.defect > 0) && !reason) reason = l.diffReason;
    }
    if (received === ordered && defect === 0) continue;
    const sup = ix.suppliers.get(pu.supplierId);
    out.push({
      id: 'reconcile:purchase:' + pu.id,
      kind: 'receiving',
      severity: value < SMALL_AMOUNT ? 'low' : 'medium',
      title: `Приёмка ${N(pu.number)}: расхождение с заказом`,
      reason: `${sup?.name ?? 'Поставщик'}: ${received < ordered ? `не довезли ${pcs(ordered - received)}` : received > ordered ? `привезли лишние ${pcs(received - ordered)}` : 'количество сошлось'}${defect ? `, брак ${pcs(defect)}` : ''}${reason ? `. Причина: ${reason.toLowerCase()}` : ''}`,
      facts: [
        { label: 'Заказано', value: pcs(ordered) },
        { label: 'Принято', value: pcs(received) },
        ...(defect ? [{ label: 'Брак', value: pcs(defect), tone: 'bad' as const }] : []),
        { label: 'На сумму', value: rub(value) },
      ],
      amount: Math.round(value),
      responsibleId: pu.authorId,
      action: { type: 'open', entity: 'purchase', id: pu.id, label: 'Открыть' },
      subject: { type: 'purchase', id: pu.id },
      date: pu.receivedAt.slice(0, 10),
      money: false,
      taskLink: { type: 'purchase', id: pu.id },
    });
  }
}

function paymentSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const { accountant } = people(db);
  for (const p of db.payments) {
    if (p.status === 'posted') continue;
    const date = p.at.slice(0, 10);
    const age = diffDays(date, today);
    const c = p.clientId ? ix.clients.get(p.clientId) : undefined;
    if (p.status === 'pending') {
      out.push({
        id: 'payment:' + p.id,
        kind: 'payment',
        severity: age >= 2 ? 'high' : p.amount < SMALL_AMOUNT ? 'low' : 'medium',
        tag: 'pending',
        title: `Перевод ${rub(p.amount)} ждёт подтверждения`,
        reason: 'Пока банк не подтвердит, долг клиента не уменьшается',
        facts: [
          { label: 'Клиент', value: c?.name ?? '—' },
          { label: 'Прислали', value: when(date, today) },
        ],
        amount: p.amount,
        responsibleId: accountant,
        action: {
          type: 'modal',
          modal: { kind: 'confirm', paymentId: p.id },
          label: 'Проверить',
          fallback: { type: 'task', link: { type: 'payment', id: p.id }, title: `Проверить перевод ${rub(p.amount)}${c ? ` от ${c.name}` : ''} по выписке`, assigneeId: accountant, label: 'Поручить', kind: 'check_transfer' },
        },
        subject: c ? { type: 'client', id: c.id } : null,
        date,
        money: true,
        taskLink: { type: 'payment', id: p.id },
      });
    } else {
      out.push({
        id: 'payment:' + p.id,
        kind: 'unknown_payment',
        severity: p.amount >= 10000 || age >= 3 ? 'high' : 'medium',
        tag: 'unidentified',
        title: `Поступление ${rub(p.amount)} не опознано`,
        reason: p.payer ? `В выписке плательщик ${p.payer.name}, а назначения нет — долг никому не уменьшен` : `Плательщик не ясен — долг никому не уменьшен${p.comment ? `. Назначение: «${p.comment}»` : ''}`,
        facts: [
          { label: 'Пришло на счёт', value: when(date, today) },
          ...(p.payer ? [{ label: 'ИНН плательщика', value: p.payer.inn }] : []),
        ],
        amount: p.amount,
        responsibleId: accountant,
        action: {
          type: 'modal',
          modal: { kind: 'identify', paymentId: p.id },
          label: 'Разнести',
          fallback: { type: 'task', link: { type: 'payment', id: p.id }, title: `Разнести поступление ${rub(p.amount)}${p.payer ? ` от ${p.payer.name}` : ''}`, assigneeId: accountant, label: 'Поручить', kind: 'identify_payment' },
        },
        subject: null,
        date,
        money: true,
        taskLink: { type: 'payment', id: p.id },
      });
    }
  }
}

/** Долги поставщикам: просроченные — по поставщику, к оплате до воскресенья — одной строкой. Как в «Деньги → Долги поставщикам». */
function supplierSignals(db: DB, today: ISODate, out: Signal[]) {
  const ix = indexes(db);
  const { accountant } = people(db);
  const w = supplierWeek(db);
  const go = (label: string, title: string): SignalAction => ({ type: 'go', to: '/money/suppliers', label, fallback: { type: 'task', link: null, title, assigneeId: accountant, label: 'Поручить' } });
  const bySup = new Map<ID, { sum: number; n: number; oldest: ISODate }>();
  for (const u of w.overdue) {
    const x = bySup.get(u.supplierId) ?? { sum: 0, n: 0, oldest: u.dueDate };
    x.sum += u.amount;
    x.n++;
    if (u.dueDate < x.oldest) x.oldest = u.dueDate;
    bySup.set(u.supplierId, x);
  }
  for (const [sid, x] of bySup) {
    const s = ix.suppliers.get(sid);
    const late = diffDays(x.oldest, today);
    out.push({
      id: 'supplier:overdue:' + sid,
      kind: 'supplier',
      severity: late >= URGENT_OVERDUE_DAYS && x.sum >= SMALL_AMOUNT ? 'high' : x.sum >= SMALL_AMOUNT ? 'medium' : 'low',
      title: `Просрочена наша оплата поставщику ${supplierRef(s?.name)}: ${rub(x.sum)}`,
      reason: '',
      facts: [
        { label: 'Поставок', value: grp(x.n) },
        { label: 'Срок был', value: fmtDay(x.oldest), tone: 'bad' },
        { label: 'Просрочка', value: days(late), tone: 'bad' },
      ],
      amount: x.sum,
      responsibleId: accountant,
      action: {
        type: 'modal',
        modal: { kind: 'supplier', supplierId: sid, amount: x.sum },
        label: 'Оплатить',
        fallback: { type: 'task', link: { type: 'supplier', id: sid }, title: `Оплатить поставщику: ${s?.name ?? ''}, ${rub(x.sum)}`, assigneeId: accountant, label: 'Поручить', kind: 'pay_supplier' },
      },
      subject: { type: 'supplier', id: sid },
      date: x.oldest,
      money: true,
      taskLink: { type: 'supplier', id: sid },
    });
  }
  if (w.thisWeekSum > 0) {
    const first = w.thisWeek[0];
    out.push({
      id: 'supplier:week:' + w.weekEnd,
      kind: 'supplier',
      severity: 'medium',
      title: `Наши оплаты поставщикам до воскресенья: ${rub(w.thisWeekSum)}`,
      reason: '',
      facts: [
        { label: 'Поставок', value: grp(w.thisWeek.length) },
        { label: 'Ближайший платёж', value: `${fmtDay(first.dueDate)}, ${rub(first.amount)}` },
      ],
      amount: w.thisWeekSum,
      responsibleId: accountant,
      action: go('График', 'Подготовить платежи поставщикам на неделю'),
      subject: null,
      date: today,
      money: true,
    });
  }
}

/* ---------- кому что показывать ---------- */

/** Бухгалтеру — только деньги: оплаты и просрочки, переводы и неопознанные поступления, кассы и деньги курьеров, долги поставщикам. */
export function signalsForRole(list: Signal[], role: RoleKey): Signal[] {
  if (role === 'accountant') return list.filter((s) => s.money);
  return list;
}

export function kindsForRole(role: RoleKey): typeof SIGNAL_KINDS {
  if (role === 'accountant') return SIGNAL_KINDS.filter((k) => k.key === 'overdue' || k.key === 'payment' || k.key === 'unknown_payment' || k.key === 'supplier' || k.key === 'reconcile');
  return SIGNAL_KINDS;
}

/* ---------- главное на виду, однотипное — группой ---------- */

/** Сколько по-настоящему важных сигналов держим на виду. */
export const IMPORTANT_MAX = 14;
/** Сколько сигналов одного вида на виду; остальные этого вида — одной строкой-группой. */
const KIND_CAP: Record<SignalKind, number> = { approve: 9, overdue: 5, payment: 3, unknown_payment: 2, supplier: 2, reconcile: 2, receiving: 1, order_delay: 3, stock_low: 2, missed_order: 1, margin_drop: 1, dead_stock: 1 };

const sizeOf = (s: Signal) => s.count ?? 1;

const GROUP_NOUN: Record<SignalKind, (n: number, more: boolean) => string> = {
  approve: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'заказ ждёт', 'заказа ждут', 'заказов ждут')} вашего решения`,
  overdue: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'клиент', 'клиента', 'клиентов')} с просрочкой оплаты`,
  payment: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'перевод ждёт', 'перевода ждут', 'переводов ждут')} подтверждения`,
  unknown_payment: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'поступление не опознано', 'поступления не опознаны', 'поступлений не опознаны')}`,
  supplier: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'наша оплата', 'наших оплаты', 'наших оплат')} поставщикам`,
  reconcile: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'расхождение', 'расхождения', 'расхождений')} по деньгам курьеров и кассы`,
  receiving: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'приёмка', 'приёмки', 'приёмок')} с расхождением`,
  order_delay: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'заказ', 'заказа', 'заказов')} с задержкой`,
  stock_low: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'товар требует пополнения', 'товара требуют пополнения', 'товаров требуют пополнения')}`,
  missed_order: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'клиент пропустил', 'клиента пропустили', 'клиентов пропустили')} привычный заказ`,
  margin_drop: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'категория', 'категории', 'категорий')} с падением маржи`,
  dead_stock: (n, m) => `${m ? 'Ещё ' : ''}${cnt(n, 'товар', 'товара', 'товаров')} без движения ${DEAD_DAYS} дней`,
};

/** Что показать одной цифрой у группы: деньги, если они есть, иначе количество. */
function groupFact(kind: SignalKind, members: Signal[]): SignalFact {
  const sum = members.reduce((z, s) => z + s.amount, 0);
  if (kind === 'stock_low' || kind === 'missed_order' || kind === 'margin_drop') {
    const n = members.reduce((z, s) => z + sizeOf(s), 0);
    return { label: 'Сколько', value: kind === 'margin_drop' ? cnt(n, 'категория', 'категории', 'категорий') : kind === 'stock_low' ? cnt(n, 'товар', 'товара', 'товаров') : cnt(n, 'клиент', 'клиента', 'клиентов') };
  }
  return { label: kind === 'overdue' ? 'Просрочено' : kind === 'dead_stock' ? 'По себестоимости' : 'Сумма', value: rub(sum), tone: kind === 'overdue' ? 'bad' : undefined };
}

export interface Arranged {
  important: Signal[]; // «Срочно» и «Важно» по одному: не больше KIND_CAP одного вида
  urgentRest: Signal[]; // срочное сверх KIND_CAP — строками-группами в «Срочно», чтобы срочное не пряталось в «Остальном»
  rest: Signal[]; // «Остальное»: группы однотипных и одиночные мелкие
}

function groupUp(by: Map<SignalKind, Signal[]>, per: Map<SignalKind, number>, severity: Signal['severity'], prefix: string): Signal[] {
  const out: Signal[] = [];
  for (const k of SIGNAL_KINDS) {
    const members = by.get(k.key);
    if (!members?.length) continue;
    if (members.length === 1) {
      out.push({ ...members[0], severity });
      continue;
    }
    const n = members.reduce((z, s) => z + sizeOf(s), 0);
    const sum = members.reduce((z, s) => z + s.amount, 0);
    const resp = new Set(members.map((s) => s.responsibleId));
    out.push({
      id: prefix + k.key,
      kind: k.key,
      severity,
      title: GROUP_NOUN[k.key](n, (per.get(k.key) ?? 0) > 0),
      reason: '',
      facts: [groupFact(k.key, members)],
      amount: sum,
      responsibleId: resp.size === 1 ? [...resp][0] : null,
      action: { type: 'go', to: `/overview/attention?kind=${k.key}`, label: 'Показать', fallback: { type: 'task', link: null, title: `Разобрать: ${k.label.toLowerCase()}`, assigneeId: null, label: 'Поручить' } },
      subject: null,
      date: members[0].date,
      money: members.every((s) => s.money),
      count: n,
      members,
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

/** Главное на виду: по важности и сумме, не больше KIND_CAP одного вида; важного — не больше IMPORTANT_MAX.
    Срочное сверх этого — строкой-группой в «Срочно» (число «Срочно» — все срочные), остальное однотипное — группой в «Остальном». */
export function arrangeSignals(list: Signal[]): Arranged {
  const sorted = [...list].sort(bySeverity);
  const important: Signal[] = [];
  const per = new Map<SignalKind, number>();
  const urgentBy = new Map<SignalKind, Signal[]>();
  const restBy = new Map<SignalKind, Signal[]>();
  const put = (m: Map<SignalKind, Signal[]>, s: Signal) => {
    const a = m.get(s.kind) ?? [];
    a.push(s);
    m.set(s.kind, a);
  };
  for (const s of sorted) {
    const n = per.get(s.kind) ?? 0;
    const room = n < KIND_CAP[s.kind];
    if (!s.count && s.severity === 'high' && room) {
      important.push(s);
      per.set(s.kind, n + 1);
    } else if (!s.count && s.severity === 'high') put(urgentBy, s);
    else if (!s.count && s.severity === 'medium' && room && important.length < IMPORTANT_MAX) {
      important.push(s);
      per.set(s.kind, n + 1);
    } else put(restBy, s);
  }
  return { important, urgentRest: groupUp(urgentBy, per, 'high', 'ugroup:'), rest: groupUp(restBy, per, 'low', 'group:') };
}

/* ---------- «Разобрано»: хранится у пользователя, чтобы не шуметь ---------- */

const KEY = 'bm-attention-done-v1';

export function loadResolved(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function saveResolved(v: Record<string, string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* хранилище недоступно — отметка живёт до перезагрузки */
  }
}

/* ---------- сколько проблем и что разобрано сегодня ---------- */

/** Сколько проблем за строками: группа «Ещё 5 заказов» — это пять проблем, а не одна строка. */
export function problemCount(list: Signal[]): number {
  return list.reduce((z, s) => z + (s.members ? s.members.length : 1), 0);
}

/** Число на вкладке «Требует внимания»: сколько проблем в работе (без отмеченных «Разобрано»). */
export function attentionCount(signals: Signal[], resolved: Record<string, string>): number {
  let n = 0;
  for (const s of signals) if (!resolved[s.id]) n++;
  return n;
}

export interface GoneSignal {
  id: string;
  title: string;
  kind: SignalKind;
  at: string; // «14:32» — когда заметили, что сигнала больше нет
}

interface SeenStore {
  day: ISODate;
  items: Record<string, { title: string; kind: SignalKind }>;
  gone: Record<string, GoneSignal>;
  important: string[];
  active: string[];
  raised: string[];
}

const SEEN_KEY = 'bm-attention-seen-v2';

function loadSeen(role: RoleKey, today: ISODate): SeenStore {
  const empty: SeenStore = { day: today, items: {}, gone: {}, important: [], active: [], raised: [] };
  try {
    const raw = localStorage.getItem(`${SEEN_KEY}|${role}`);
    const v = raw ? (JSON.parse(raw) as SeenStore) : null;
    return v && v.day === today && v.items ? { ...empty, ...v } : empty;
  } catch {
    return empty;
  }
}

/** Сигналы, которые были сегодня и пропали, потому что дело сделали (платёж разнесли, поставщику заплатили),
    и строки, которые поднялись в «Срочно» и «Важно» на место разобранных. Хранится у пользователя по роли и дню. */
export function trackAttention(role: RoleKey, today: ISODate, time: string, all: Signal[], active: Signal[], important: Signal[]): { gone: GoneSignal[]; raised: Set<string> } {
  const st = loadSeen(role, today);
  const ids = new Set(all.map((s) => s.id));
  let changed = false;
  for (const [id, it] of Object.entries(st.items)) {
    if (ids.has(id)) continue;
    st.gone[id] = { id, title: it.title, kind: it.kind, at: time };
    delete st.items[id];
    changed = true;
  }
  for (const s of all) {
    if (st.gone[s.id]) {
      delete st.gone[s.id];
      changed = true;
    }
    if (!st.items[s.id] || st.items[s.id].title !== s.title) {
      st.items[s.id] = { title: s.title, kind: s.kind };
      changed = true;
    }
  }
  const imp = important.map((s) => s.id);
  const act = active.map((s) => s.id);
  const raised = new Set(st.raised);
  if (st.important.length) {
    const prevImp = new Set(st.important);
    const prevAct = new Set(st.active);
    for (const id of imp) if (!prevImp.has(id) && prevAct.has(id)) raised.add(id);
  }
  const impSet = new Set(imp);
  for (const id of [...raised]) if (!impSet.has(id)) raised.delete(id);
  if (changed || st.important.join() !== imp.join() || st.active.join() !== act.join() || st.raised.join() !== [...raised].join()) {
    st.important = imp;
    st.active = act;
    st.raised = [...raised];
    try {
      localStorage.setItem(`${SEEN_KEY}|${role}`, JSON.stringify(st));
    } catch {
      /* хранилище недоступно — счёт живёт до перезагрузки */
    }
  }
  return { gone: Object.values(st.gone).sort((a, b) => b.at.localeCompare(a.at)), raised };
}
