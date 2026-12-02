import { useEffect, useRef, useState } from 'react';
import { ScanBarcode, Check, ArrowRight, Trash2 } from 'lucide-react';
import { getDB, useDB, useDBVersion } from '../../data/store';
import { useSession } from '../../roles/session';
import { isProductBarcode } from '../../data/codes';
import { retryPendingRemote, useRemoteStatus } from '../../data/remote';
import { validMoney } from '../../data/money';
import { productBarcodes } from '../../data/barcodes';
import type { PackKey, Product } from '../../data/types';
import { Button, Field, Input, Modal, Notice, Select, fmt, toast } from '../../ui';
import { ProductPhoto } from '../../shell/ProductPhoto';
import { ProductPicker } from './ProductPicker';
import { act } from './act';
import { useQuickDraft } from './useQuickDraft';
import './quick-entry.css';

export function QuickEntry({ onClose }: { onClose: () => void }) {
  const remoteStatus = useRemoteStatus();
  const db = useDB(); useDBVersion(); const { me, can } = useSession();
  const { draft, update, persist, clear, reloadServer, keepLocal, status, error: saveError, storageError, ref: draftRef } = useQuickDraft(me.id);
  const [error, setError] = useState(''); const [unknown, setUnknown] = useState('');
  const [finding, setFinding] = useState(false); const [linkProduct, setLinkProduct] = useState<Product | null>(null);
  const [pack, setPack] = useState<PackKey>('pcs'); const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState(''); const [newBrand, setNewBrand] = useState('');
  const [newCost, setNewCost] = useState(''); const [newRetail, setNewRetail] = useState(''); const [newWholesale, setNewWholesale] = useState('');
  const [newBox, setNewBox] = useState(false); const [boxQty, setBoxQty] = useState('');
  const [review, setReview] = useState(false); const [done, setDone] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null); const qtyRef = useRef<HTMLInputElement>(null);
  const current = db.products.find(p => p.id === draft.current?.productId);
  useEffect(() => { if (!busy && !review && current) qtyRef.current?.focus(); }, [busy, review, current?.id]);
  const focusScan = () => requestAnimationFrame(() => scanRef.current?.focus({ preventScroll: true }));
  const selectProduct = (p: Product) => {
    const old = draftRef.current.lines.find(l => l.productId === p.id);
    const expectedQty = old?.expectedQty ?? db.stock.find(s => s.productId === p.id && s.location === 'warehouse')?.onHand ?? 0;
    update(d => ({ ...d, scan: '', current: { productId: p.id, expectedQty, qty: old ? String(old.qty) : '' } }));
    setFinding(false); setCreating(false); setNewName(''); setNewBrand(''); setNewCost(''); setNewRetail(''); setNewWholesale(''); setUnknown(''); setError('');
    requestAnimationFrame(() => { qtyRef.current?.focus({ preventScroll: true }); qtyRef.current?.select(); });
  };
  const scan = () => {
    const code = (draft.scan || '').trim(); if (!code) return;
    if (!isProductBarcode(code)) { setError('Пока подходят товарные коды EAN-8 и EAN-13: 8 или 13 цифр. Для другого кода найдите товар по названию.'); return; }
    const matches = db.products.filter(p => productBarcodes(p).some(b => b.code === code));
    if (matches.length === 1) { selectProduct(matches[0]); return; }
    if (matches.length > 1) { setError('Код указан у нескольких товаров. Проверьте карточки.'); return; }
    setNewName(''); setNewBrand(''); setNewCost(''); setNewRetail(''); setNewWholesale('');
    setCreating(false); setUnknown(code); setLinkProduct(null); setFinding(true); setError('');
  };
  const next = () => {
    const c = draftRef.current.current; if (!c) return;
    if (!/^\d+$/.test(c.qty) || !Number.isSafeInteger(Number(c.qty)) || Number(c.qty) > 1000000) { setError('Введите количество в штуках: от 0 до 1 000 000.'); qtyRef.current?.focus(); return; }
    if (draftRef.current.lines.length >= 500 && !draftRef.current.lines.some(l => l.productId === c.productId)) { setError('В черновике уже 500 товаров. Сохраните их и начните следующий ввод.'); return; }
    update(d => ({ ...d, current: undefined, scan: '', lines: [...d.lines.filter(l => l.productId !== c.productId), { productId: c.productId, qty: Number(c.qty), expectedQty: c.expectedQty }] }));
    setError(''); focusScan();
  };
  const bind = async () => {
    if (!linkProduct || busy) return;
    setBusy(true); setError('');
    try {
      if (!await persist()) return;
      const pk = linkProduct.packs.find(p => p.key === pack)!;
      const r = await act('product.bindBarcode', { productId: linkProduct.id, pack, qty: pk.qty, barcode: unknown }, me.id);
      if (!r.ok) { setError(r.error); return; }
      const p = linkProduct; setLinkProduct(null); selectProduct(p); toast('Штрихкод привязан. Введите количество в штуках.');
    } finally { setBusy(false); }
  };
  const createProduct = async () => {
    if (busy) return;
    if (!newName.trim()) { setError('Введите название товара.'); return; }
    const parsePrice = (value: string) => !value.trim() ? undefined : /^\d+(?:[.,]\d{1,2})?$/.test(value.trim()) ? Number(value.trim().replace(',', '.')) : NaN;
    const cost = parsePrice(newCost), retailPrice = parsePrice(newRetail), wholesalePrice = parsePrice(newWholesale);
    if ((cost !== undefined && !validMoney(cost)) || (retailPrice !== undefined && !validMoney(retailPrice)) || (wholesalePrice !== undefined && !validMoney(wholesalePrice))) { setError('Цена должна быть больше нуля, с точностью до копеек. Если цена пока неизвестна, оставьте поле пустым.'); return; }
    if (wholesalePrice !== undefined && retailPrice === undefined) { setError('Укажите розничную цену или оставьте обе цены продажи пустыми.'); return; }
    if (wholesalePrice !== undefined && retailPrice !== undefined && wholesalePrice > retailPrice) { setError('Оптовая цена не может быть выше розничной.'); return; }
    const packQty = newBox ? Number(boxQty) : 1;
    if (!Number.isSafeInteger(packQty) || packQty < 1 || packQty > 1000000) { setError('Укажите, сколько штук в коробке: от 1 до 1 000 000.'); return; }
    setBusy(true); setError('');
    try {
      if (remoteStatus.hasPending) {
        const checked = await retryPendingRemote();
        if (!checked.ok) { setError(checked.error); return; }
      }
      if (!await persist()) return;
      const existing = getDB().products.find(p => productBarcodes(p).some(b => b.code === unknown));
      if (existing) { selectProduct(existing); toast('Товар уже сохранён. Введите количество.'); return; }
      const r = await act('product.createFromScan', { name: newName.trim(), brand: newBrand.trim(), barcode: unknown, packQty, cost, retailPrice, wholesalePrice }, me.id);
      if (!r.ok) { setError(r.error); return; }
      const created = getDB().products.find(p => p.id === r.id);
      if (!created) { setError('Не удалось открыть созданный товар. Найдите его по штрихкоду.'); return; }
      selectProduct(created);
      await persist();
      toast('Товар создан. Теперь введите количество в штуках.');
    } finally { setBusy(false); requestAnimationFrame(() => qtyRef.current?.focus({ preventScroll: true })); }
  };
  const commit = async () => {
    if (busy) return; setBusy(true); setError('');
    try {
      if (!await persist()) return;
      const d = draftRef.current;
      const r = await act('stock.quickEntry', { draftId: d.id, expectedVersion: d.version }, me.id);
      if (!r.ok) { setError(r.error); return; }
      clear(); setDone(true);
    } finally { setBusy(false); }
  };
  const close = async () => {
    if (busy) return;
    if (creating && (newName.trim() || newCost.trim() || newRetail.trim() || newWholesale.trim()) && !window.confirm('Карточка ещё не создана. Закрыть окно без сохранения введённых данных? Черновик остатков останется.')) return;
    setBusy(true);
    const saved = await persist();
    setBusy(false);
    if (saved || window.confirm('Черновик пока не сохранён на сервере. Закрыть окно? Копия останется на этом устройстве.')) onClose();
  };
  if (done) return <Modal title="Остатки сохранены" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Готово</Button>}><Notice tone="ok">Обновлено товаров: {draft.lines.length}. Указанное количество теперь записано на складе.</Notice></Modal>;
  return <Modal title={review ? 'Проверьте новые остатки' : 'Быстрый ввод'} sub="Считаем то, что сейчас есть на складе" onClose={() => { void close(); }} footer={<>
    <span className="quick-status" role="status">{creating ? 'Карточка ещё не создана' : status}</span>
    {review ? <><Button disabled={busy} onClick={() => setReview(false)}>Назад</Button><Button variant="primary" disabled={busy} onClick={commit}>{busy ? 'Сохраняем…' : 'Подтвердить остатки'}</Button></> : !creating && <Button variant="primary" disabled={busy || !draft.lines.length || !!draft.current} onClick={() => setReview(true)}>Проверить и сохранить ({draft.lines.length})</Button>}
  </>}>
    <div className="quick-entry">
      {!creating && <Notice>Введите <strong>общее количество в штуках</strong>. Оно заменит остаток склада. Для новой поставки используйте «Принять поставку».</Notice>}
      {(error || saveError || storageError) && <Notice tone="warn">{error || saveError || storageError}{saveError && <>{remoteStatus.hasPending && <Button size="sm" disabled={busy} onClick={async () => { setBusy(true); try { await retryPendingRemote(); await persist(); } finally { setBusy(false); } }}>Проверить предыдущее сохранение</Button>}<Button size="sm" disabled={busy} onClick={() => { void persist(); }}>Повторить сохранение черновика</Button><Button size="sm" disabled={busy} onClick={() => { void keepLocal(); }}>Сохранить черновик этого устройства</Button><Button size="sm" disabled={busy} onClick={reloadServer}>Загрузить серверный черновик</Button></>}</Notice>}
      <fieldset disabled={busy} className="quick-fields">
      {!review && !draft.current && <>
        {!creating && <><Field label="1. Пикните штрихкод товара">
          <Input ref={scanRef} autoFocus value={draft.scan || ''} onChange={e => { update(d => ({ ...d, scan: e.target.value.slice(0, 160) })); setUnknown(''); setLinkProduct(null); setCreating(false); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); scan(); } }} icon={<ScanBarcode />} placeholder="Сканируйте или введите код" aria-label="Штрихкод быстрого ввода" />
        </Field>
        <p className="muted">Сканер вводит код и нажимает Enter. Если товар не открылся, нажмите «Найти по коду».</p>
        <div className="quick-actions"><Button onClick={scan}>Найти по коду</Button><Button variant="ghost" onClick={() => { setUnknown(''); setCreating(false); setFinding(v => !v); }}>Найти по названию</Button></div></>}
        {unknown && !creating && <Notice tone="warn">Код {unknown} пока не знаком. Привяжите его к товару из каталога или создайте новый.</Notice>}
        {unknown && !creating && can('editCatalog') && <Button onClick={() => { setCreating(true); setLinkProduct(null); setFinding(false); setNewBox(false); setBoxQty(''); setError(''); }}>Создать новый товар</Button>}
        {creating && <div className="quick-current">
          <h3>Новый товар</h3>
          <p className="muted">Штрихкод: {unknown}</p>
          <Field label="Название товара"><Input autoFocus aria-label="Название нового товара" value={newName} maxLength={300} disabled={!!remoteStatus.hasPending} onChange={e => { setNewName(e.target.value); setError(''); }} placeholder="Например, средство для посуды 500 мл" /></Field>
          <Field label="Бренд (необязательно)"><Input aria-label="Бренд нового товара" value={newBrand} maxLength={100} disabled={!!remoteStatus.hasPending} onChange={e => setNewBrand(e.target.value)} placeholder="Можно заполнить позже" /></Field>
          <div className="quick-prices">
            <Field label="Закупочная цена, ₽/шт."><Input aria-label="Закупочная цена нового товара" inputMode="decimal" value={newCost} disabled={!!remoteStatus.hasPending} onChange={e => { setNewCost(e.target.value); setError(''); }} placeholder="Можно позже" /></Field>
            <Field label="Розничная цена, ₽/шт."><Input aria-label="Розничная цена нового товара" inputMode="decimal" value={newRetail} disabled={!!remoteStatus.hasPending} onChange={e => { setNewRetail(e.target.value); setError(''); }} placeholder="Можно позже" /></Field>
            <Field label="Оптовая цена, ₽/шт."><Input aria-label="Оптовая цена нового товара" inputMode="decimal" value={newWholesale} disabled={!!remoteStatus.hasPending} onChange={e => { setNewWholesale(e.target.value); setError(''); }} placeholder="Как розничная" /></Field>
          </div>
          <p className="muted">Цены за одну штуку, даже для коробки. Если оптовая цена не указана, используем розничную.</p>
          <Field label="Где находится этот штрихкод?"><Select value={newBox ? 'box' : 'pcs'} disabled={!!remoteStatus.hasPending} onChange={e => setNewBox(e.target.value === 'box')} options={[{ value: 'pcs', label: 'На одной штуке' }, { value: 'box', label: 'На коробке' }]} /></Field>
          {newBox && <Field label="Сколько штук в коробке?"><Input aria-label="Штук в новой коробке" inputMode="numeric" value={boxQty} disabled={!!remoteStatus.hasPending} onChange={e => setBoxQty(e.target.value)} /></Field>}
          <p className="muted">Карточка сохранится сразу. Цены можно будет изменить в карточке товара. Без розничной и оптовой цены товар не продаётся.</p>
          <Button variant="primary" onClick={createProduct}>Создать и ввести количество</Button>
          <Button variant="ghost" onClick={() => { setCreating(false); setFinding(true); }}>Вернуться к поиску</Button>
        </div>}
        {finding && <ProductPicker includeInactive location="warehouse" autoFocus onPick={p => { if (unknown) { setLinkProduct(p); setPack('pcs'); } else selectProduct(p); }} placeholder="Начните вводить название товара" />}
        {linkProduct && <div className="quick-current"><strong>{linkProduct.name}</strong><Field label="На какой упаковке этот штрихкод?"><Select value={pack} onChange={e => setPack(e.target.value as PackKey)} options={linkProduct.packs.map(p => ({ value: p.key, label: `${p.name} - ${p.qty} шт.` }))} /></Field><Button onClick={bind} disabled={!can('editCatalog')}>Привязать код к этому товару</Button>{!can('editCatalog') && <p>Привязать код может владелец или сотрудник с правом редактирования товаров.</p>}</div>}
      </>}
      {!review && draft.current && <>
        <div className="quick-current"><div className="quick-product">{current && <ProductPhoto product={current} size={56} />}<div><strong>{current?.name ?? 'Товар удалён'}</strong><p className="muted">По учёту на складе: {fmt.num(draft.current.expectedQty)} шт.</p></div></div>
        {draft.lines.some(l => l.productId === draft.current?.productId) && <Notice>Этот товар уже есть в черновике. Новое число заменит ранее введённое.</Notice>}
        <Field label="2. Сколько всего штук на складе?"><Input ref={qtyRef} className="quick-quantity" inputMode="numeric" pattern="[0-9]*" value={draft.current.qty} onChange={e => { const value = e.target.value; if (!/^\d{0,7}$/.test(value)) { update(d => ({ ...d, current: d.current ? { ...d.current, qty: '' } : undefined })); setError('Введите целое количество без знаков и дробной части.'); return; } setError(''); update(d => ({ ...d, current: d.current ? { ...d.current, qty: value } : undefined })); }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); next(); } }} placeholder="Например, 48" aria-label="Количество в штуках" /></Field>
        <p className="muted">Даже если сканировали коробку, введите общее число штук. Ноль означает, что товара нет.</p>
        <Button variant="primary" icon={<ArrowRight />} onClick={next} disabled={!current}>Следующий товар</Button>
        <Button variant="ghost" onClick={() => { update(d => ({ ...d, current: undefined })); focusScan(); }}>Пропустить этот товар</Button></div>
      </>}
      {!!draft.lines.length && <section className="quick-lines"><h3>{review ? 'Было → станет, шт.' : `В черновике: ${draft.lines.length}`}</h3>{review && <><p>Проверьте числа. Пустые и пропущенные товары не изменятся.</p>{draft.lines.some(l => (db.stock.find(s => s.productId === l.productId && s.location === 'warehouse')?.onHand ?? 0) !== l.expectedQty) && <Notice tone="warn">Склад изменился после начала ввода. Сначала пересчитайте эти товары заново.<Button onClick={() => { if (window.confirm('Вы повторно пересчитали товары после изменения склада? Введённые вами числа станут новым остатком.')) { update(d => ({ ...d, lines: d.lines.map(l => ({ ...l, expectedQty: db.stock.find(s => s.productId === l.productId && s.location === 'warehouse')?.onHand ?? 0 })) })); setError(''); } }}>Я пересчитал товары заново</Button></Notice>}</>}{draft.lines.map(l => <div key={l.productId} className="quick-line"><button type="button" onClick={() => { const p = db.products.find(p => p.id === l.productId); if (p) { setReview(false); selectProduct(p); } }}><span>{db.products.find(p => p.id === l.productId)?.name ?? l.productId}</span><strong>{l.expectedQty} → {l.qty}</strong></button><Button variant="ghost" icon={<Trash2 />} aria-label={`Убрать ${db.products.find(p => p.id === l.productId)?.name}`} onClick={() => update(d => ({ ...d, lines: d.lines.filter(x => x.productId !== l.productId) }))} /></div>)}</section>}
      {!draft.lines.length && !draft.current && !creating && <p className="muted"><Check size={14} /> Можно закрыть окно и продолжить позже. Остатки изменятся только после подтверждения.</p>}
      </fieldset>
    </div>
  </Modal>;
}
