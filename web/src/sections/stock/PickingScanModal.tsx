import { useRef, useState } from 'react';
import { ScanBarcode } from 'lucide-react';
import type { ID } from '../../data/types';
import { dispatchAsync as dispatch, useDB, useDBVersion } from '../../data/store';
import { useSession } from '../../roles/session';
import { Button, ConfirmButton, Input, Modal, Notice, fmt } from '../../ui';
import './picking-scan.css';

export function PickingScanModal({ orderId, onClose }: { orderId: ID; onClose: () => void }) {
  const db = useDB();
  useDBVersion();
  const { me } = useSession();
  const order = db.orders.find(o => o.id === orderId);
  const input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [last, setLast] = useState('');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  if (!order) return null;
  const needed = new Map<string, number>();
  for (const line of order.lines) needed.set(line.productId, (needed.get(line.productId) ?? 0) + line.qty - line.shipped);
  const scanned = new Map<string, number>();
  for (const s of order.pickScans ?? []) if (!s.voided) scanned.set(s.productId, (scanned.get(s.productId) ?? 0) + s.qty - (s.consumed ?? 0));
  const rows = [...needed].filter(([,qty]) => qty > 0).map(([id, qty]) => ({ id, qty, done: scanned.get(id) ?? 0, p: db.products.find(p => p.id === id) }));
  const complete = rows.length > 0 && rows.every(r => r.done === r.qty);
  const scan = async () => {
    if (!code.trim() || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    const value = code.trim();
    const r = await dispatch('order.pickScan', { orderId, barcode: value, scanId: crypto.randomUUID() }, me.id);
    pendingRef.current = false;
    setPending(false);
    setCode('');
    if (!r.ok) { setError(r.error); setLast(''); }
    else { setError(''); setLast(r.info ?? `Код ${value} принят`); }
    input.current?.focus();
  };
  const confirm = async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    const r = await dispatch('order.pick', { orderId, stage: 'picked' }, me.id);
    pendingRef.current = false;
    setPending(false);
    if (!r.ok) setError(r.error); else onClose();
  };
  return <Modal wide title={`Сверка по накладной · заказ № ${order.number}`} sub="Сканируйте каждую штуку или штрихкод целой коробки. Прогресс сохраняется." onClose={onClose}
    footer={<><Button onClick={onClose}>Закрыть</Button><Button variant="primary" disabled={!complete || pending} onClick={confirm}>Подтвердить сверку</Button></>}>
    <div className="stock-scan-input"><Input ref={input} autoFocus size="lg" icon={<ScanBarcode />} aria-label="Штрихкод для сверки" placeholder="Штрихкод товара или коробки" value={code} onChange={e => setCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); scan(); } }} /><Button onClick={scan} disabled={!code.trim() || pending}>Добавить</Button></div>
    {error ? <div role="alert"><Notice tone="bad">{error}</Notice></div> : null}
    {last ? <div role="status"><Notice tone="ok">{last}</Notice></div> : null}
    <p className="muted">Сверено {rows.filter(r => r.done === r.qty).length} из {rows.length} позиций. Сканирование не списывает остатки. Списание произойдёт после подтверждения отгрузки.</p>
    <div className="stock-scan-list">{rows.map(r => <div className="stock-scan-row" key={r.id}>
      <div><strong>{r.p?.name ?? r.id}</strong><div className="muted t-12">{r.p?.sku}</div></div>
      <div className="stock-scan-count"><strong>{fmt.qty(r.done)} / {fmt.qty(r.qty)}</strong><span>{r.done === r.qty ? 'Сверено' : `Осталось ${fmt.qty(r.qty-r.done)}`}</span></div>
      {r.done > 0 ? <ConfirmButton size="sm" onConfirm={async () => { const result = await dispatch('order.pickReset', {orderId, productId:r.id}, me.id); if (!result.ok) setError(result.error); else {setError('');setLast('Сканирования позиции сброшены. Пересканируйте товар.');} }}>Пересканировать</ConfirmButton> : null}
    </div>)}</div>
  </Modal>;
}
