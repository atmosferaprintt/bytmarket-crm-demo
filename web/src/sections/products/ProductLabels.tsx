import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { Printer } from 'lucide-react';
import type { Product } from '../../data/types';
import { productBarcodes } from '../../data/barcodes';
import { isProductBarcode } from '../../data/codes';
import { Button, Field, Input, Modal, Notice, Select } from '../../ui';
import { printElement } from '../../ui/printElement';
import './product-labels.css';

export function ProductLabels({ product, onClose }: { product: Product; onClose: () => void }) {
  const codes = productBarcodes(product).filter(b => isProductBarcode(b.code));
  const [code, setCode] = useState(codes[0]?.code ?? '');
  const [count, setCount] = useState('1'); const [format, setFormat] = useState('a4');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const preview = useRef<HTMLDivElement>(null);
  const selected = codes.find(b => b.code === code);
  useEffect(() => {
    const svg = preview.current?.querySelector('svg');
    if (svg && selected) JsBarcode(svg, code, { format: code.length === 8 ? 'EAN8' : 'EAN13', width: 2, height: 70, fontSize: 16, marginLeft: 22, marginRight: 22, marginTop: 2, marginBottom: 2, background: '#ffffff', lineColor: '#000000' });
  }, [code]);
  const print = async () => {
    if (!/^\d+$/.test(count) || Number(count) < 1 || Number(count) > 200) { setError('Введите количество этикеток от 1 до 200.'); return; }
    if (!preview.current || !selected || busy) return;
    setBusy(true); setError('');
    try {
      const sheet = document.createElement('div'); sheet.className = 'label-sheet';
      for (let i = 0; i < Number(count); i++) sheet.appendChild(preview.current.firstElementChild!.cloneNode(true));
      await printElement(sheet, `Этикетки - ${product.name}`, format === 'a4'
        ? '@page{size:A4;margin:10mm}.label-sheet{display:grid;grid-template-columns:repeat(3,58mm);gap:3mm;align-content:start}.product-label{break-inside:avoid;page-break-inside:avoid;border:0.2mm dashed #bbb}'
        : '@page{size:58mm 40mm;margin:0}.label-sheet{display:block}.product-label{break-after:page;page-break-after:always;border:0}.product-label:last-child{break-after:auto;page-break-after:auto}');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return <Modal title="Печать этикеток" sub={product.name} onClose={onClose} footer={<><Button onClick={onClose}>Закрыть</Button><Button variant="primary" icon={<Printer />} disabled={busy || !selected} onClick={print}>{busy ? 'Готовим…' : 'Печать'}</Button></>}>
    {error && <Notice tone="warn">{error}</Notice>}
    {!selected ? <Notice tone="warn">У товара нет корректного EAN-8 или EAN-13. Укажите код в карточке товара.</Notice> : <>
      <div className="label-controls">
        <Field label="Штрихкод и упаковка"><Select aria-label="Штрихкод этикетки" value={code} onChange={e => setCode(e.target.value)} options={codes.map(b => ({value:b.code,label:`${b.pack.name} (${b.pack.qty} шт.) · ${b.code}`}))}/></Field>
        <Field label="Количество этикеток"><Input aria-label="Количество этикеток" inputMode="numeric" value={count} onChange={e => setCount(e.target.value)}/></Field>
        <Field label="Бумага"><Select aria-label="Бумага для этикеток" value={format} onChange={e => setFormat(e.target.value)} options={[{value:'a4',label:'Обычный лист A4'}, {value:'roll',label:'Рулон этикеток 58 × 40 мм'}]}/></Field>
      </div>
      <p className="muted">Нажмите «Печать» и выберите свой принтер. Масштаб - 100%, колонтитулы выключены. Для рулона размер бумаги в настройках принтера должен быть 58 × 40 мм.</p>
      <div className="label-preview" ref={preview}><article className="product-label"><div className="label-name">{product.name}</div><svg role="img" aria-label={`Штрихкод ${code}`} /><div className="label-sku">{product.sku} · {selected.pack.qty === 1 ? '1 шт.' : `${selected.pack.qty} шт. в упаковке`}</div></article></div>
      <p className="muted">Этикетка содержит код для поиска товара в CRM. Печать не меняет остатки.</p>
    </>}
  </Modal>;
}
