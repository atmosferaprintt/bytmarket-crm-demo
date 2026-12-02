import { useRef, useState } from 'react';
import { FileUp, Plus, X } from 'lucide-react';
import { useDB } from '../../data/store';
import { extractInvoiceFile, isServerMode, type InvoiceExtract } from '../../data/remote';
import { useSession } from '../../roles/session';
import { useOpenEntity } from '../../shell/entities';
import { Button, Checkbox, Field, Input, Modal, MoneyInput, Notice, QtyInput, Select, fmt, toast } from '../../ui';
import { ProductPicker } from '../stock/ProductPicker';
import { LOCATION_OPTIONS } from '../stock/calc';
import { act } from '../stock/act';
import type { LocationKey, Product } from '../../data/types';
import './invoice-import.css';

type Row = { key: number; name: string; productId: string; quantity: number; price: number | '' };
const norm = (s: string) => s.toLocaleLowerCase('ru').replace(/[^а-яёa-z0-9]/g, '');
export function InvoiceImportModal({ onClose }: { onClose: () => void }) {
  const db = useDB(); const { me } = useSession(); const open = useOpenEntity();
  const seq = useRef(0); const fileInput = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState(''); const [text, setText] = useState(''); const [warnings, setWarnings] = useState<string[]>([]);
  const [supplierId, setSupplierId] = useState(db.suppliers[0]?.id || '');
  const [supplierName, setSupplierName] = useState('');
  const [location, setLocation] = useState<LocationKey>('warehouse');
  const [number, setNumber] = useState(''); const [date, setDate] = useState(db.meta.today);
  const [busy, setBusy] = useState(false); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const [reviewed, setReviewed] = useState(false); const [choosing, setChoosing] = useState<number | null>(null);
  const patch = (key: number, change: Partial<Row>) => { setReviewed(false); setRows(items => items.map(row => row.key === key ? { ...row, ...change } : row)); };
  const match = (row: InvoiceExtract['rows'][number]) => {
    const matches = db.products.filter(p => (row.barcode && p.packs.some(pack => pack.barcode === row.barcode)) || norm(p.name) === norm(row.name));
    return matches.length === 1 ? matches[0].id : '';
  };
  const load = async (file: File) => {
    setBusy(true); setError('');
    try {
      const result = await extractInvoiceFile(file);
      setName(file.name); setText(result.text); setWarnings(result.warnings); setReviewed(false); setChoosing(null);
      setRows(result.rows.map(row => ({ key: ++seq.current, name: row.name, productId: match(row), quantity: Number.isSafeInteger(row.quantity) && row.quantity! > 0 ? row.quantity! : 0, price: row.price ?? '' })));
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось прочитать файл'); }
    finally { setBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  };
  const choose = (p: Product) => {
    if (choosing !== null) patch(choosing, { productId: p.id });
    else { setReviewed(false); setRows(items => [...items, { key: ++seq.current, name: p.name, productId: p.id, quantity: 0, price: '' }]); }
    setChoosing(null);
  };
  const total = rows.reduce((s, r) => s + r.quantity * Number(r.price || 0), 0);
  const missing = rows.some(r => !r.productId || !Number.isSafeInteger(r.quantity) || r.quantity <= 0 || r.price === '' || r.price <= 0);
  const duplicate = new Set(rows.map(r => r.productId)).size !== rows.length;
  const submit = async () => {
    if (saving || !reviewed || !rows.length || missing || duplicate || (!supplierId && !supplierName.trim()) || !date) return;
    setSaving(true); setError('');
    try {
      const result = await act('purchase.fromInvoice', { supplierId, supplierName: supplierName.trim(), location, expectedAt: date, comment: `Накладная ${number || 'без номера'} от ${date}. Файл: ${name || 'ручной ввод'}`.slice(0, 2000), lines: rows.map(r => ({ productId: r.productId, boxes: r.quantity, boxSize: 1, price: Number(r.price) })) }, me.id);
      if (!result.ok) { setError(result.error); return; }
      toast('Накладная сохранена. Нажмите «Принять товар» для сверки.');
      onClose(); open('purchase', result.id!);
    } finally { setSaving(false); }
  };
  return <Modal wide title="Накладная поставщика" onClose={busy || saving ? () => {} : onClose} footer={<>
    <span className="stock-doc-total">{rows.length} позиций · {fmt.money(total)}</span><span className="spacer" />
    <Button onClick={onClose} disabled={busy || saving}>Отмена</Button>
    <Button variant="primary" loading={saving} disabled={busy || !reviewed || !rows.length || missing || duplicate || (!supplierId && !supplierName.trim()) || !date} onClick={submit}>Сохранить накладную</Button>
  </>}>
    <Notice>Загрузите файл, сопоставьте товары и проверьте количество в штуках и цену за штуку. Остатки изменятся только после отдельного подтверждения приёмки.</Notice>
    <div className="invoice-upload">
      <input ref={fileInput} type="file" accept=".pdf,.png,.jpg,.jpeg,.xls,.xlsx,.csv" hidden onChange={e => { const file = e.target.files?.[0]; if (file) void load(file); }} />
      <Button icon={<FileUp />} loading={busy} disabled={!isServerMode || saving || rows.length > 0} onClick={() => fileInput.current?.click()}>Загрузить фото или файл</Button>
      <span className="t-13 muted">{name || 'Фото, PDF, Excel или CSV · до 10 МБ'}</span>
      {!isServerMode && <Notice>Распознавание файлов доступно в рабочей CRM на сервере.</Notice>}
    </div>
    {busy && <Notice>Читаем документ. Для фотографии может потребоваться около минуты.</Notice>}
    {error && <Notice tone="bad">{error}</Notice>}
    {warnings.map((warning, i) => <Notice key={i} tone="warn">{warning}</Notice>)}
    {text && <details><summary>Текст из файла для проверки</summary><pre className="invoice-text">{text}</pre></details>}
    <div className="invoice-head">
      <Field label="Поставщик"><Select aria-label="Поставщик накладной" value={supplierId} onChange={e => { setSupplierId(e.target.value); setReviewed(false); }} options={[{value: '', label: 'Новый поставщик'}, ...db.suppliers.map(s => ({ value: s.id, label: s.name }))]} /></Field>
      <Field label="Номер накладной"><Input value={number} onChange={e => setNumber(e.target.value)} maxLength={80} /></Field>
      <Field label="Дата документа"><Input type="date" required value={date} onChange={e => {setDate(e.target.value);setReviewed(false);}} /></Field>
      <Field label="Куда принять"><Select value={location} onChange={e => {setLocation(e.target.value as LocationKey);setReviewed(false);}} options={LOCATION_OPTIONS} /></Field>
    </div>
    {!supplierId && <Field label="Название нового поставщика"><Input aria-label="Название нового поставщика" value={supplierName} maxLength={200} onChange={e => {setSupplierName(e.target.value);setReviewed(false);}} placeholder="Например, ООО АВС ГРУПП" /></Field>}
    <div className="invoice-rows">
      {rows.map(row => <div className="invoice-line" key={row.key}>
        <div className="invoice-product"><div className="t-13 muted">В файле: {row.name}</div><Button onClick={() => setChoosing(row.key)} disabled={saving}>{db.products.find(p => p.id === row.productId)?.name || 'Выбрать товар из каталога'}</Button></div>
        <Field label="Всего штук"><QtyInput ariaLabel={`Штук: ${row.name}`} value={row.quantity} onChange={quantity => patch(row.key, { quantity })} min={0} /></Field>
        <Field label="Цена за штуку"><MoneyInput ariaLabel={`Цена: ${row.name}`} value={row.price} onChange={price => patch(row.key, {price})} /></Field>
        <span className="num w-600">{fmt.money(row.quantity * Number(row.price || 0))}</span>
        <Button icon={<X />} iconOnly aria-label={`Удалить: ${row.name}`} onClick={() => { setRows(items => items.filter(r => r.key !== row.key));setReviewed(false); }} />
      </div>)}
    </div>
    {choosing !== null ? <Modal title="Выберите товар из каталога" onClose={() => setChoosing(null)}><div className="invoice-pick"><span>В накладной: {rows.find(r => r.key === choosing)?.name}</span><ProductPicker includeInactive autoFocus onPick={choose} placeholder="Найти товар по названию или штрихкоду" /></div></Modal> : null}
    {rows.length < 400 && <div><Button icon={<Plus />} onClick={() => {const key=++seq.current;setRows(items=>[...items,{key,name:'Новая строка',productId:'',quantity:0,price:''}]);setChoosing(key);setReviewed(false);}} disabled={busy || saving}>Добавить строку</Button></div>}
    {duplicate && rows.every(r => r.productId) && <Notice tone="warn">Один товар выбран в нескольких строках. Объедините количество в одной строке и удалите повтор.</Notice>}
    {rows.length > 0 && <Checkbox checked={reviewed} onChange={setReviewed}>Проверил поставщика, товары, количество в штуках, цены и итоговую сумму</Checkbox>}
  </Modal>;
}
