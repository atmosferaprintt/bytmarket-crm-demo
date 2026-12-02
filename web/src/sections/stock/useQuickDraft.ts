import { useEffect, useRef, useState } from 'react';
import { getDB } from '../../data/store';
import { act } from './act';
export type QuickLine = { productId: string; qty: number; expectedQty: number };
export type QuickDraft = { id: string; version: number; lines: QuickLine[]; current?: { productId: string; qty: string; expectedQty: number }; scan?: string };
const content = (d: QuickDraft) => JSON.stringify({ id: d.id, lines: d.lines, current: d.current, scan: d.scan || '' });
export function useQuickDraft(actorId: string) {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const key = `bm-quick-stock-${actorId}`;
  const [storageError, setStorageError] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Черновик сохраняется автоматически');
  const [draft, setDraft] = useState<QuickDraft>(() => {
    let local: QuickDraft | undefined;
    try { const value = JSON.parse(localStorage.getItem(key) || 'null'); if (value && typeof value.id === 'string' && Array.isArray(value.lines) && value.lines.length <= 500 && value.lines.every((l: QuickLine) => l && typeof l.productId === 'string' && Number.isSafeInteger(l.qty) && l.qty >= 0 && Number.isSafeInteger(l.expectedQty) && l.expectedQty >= 0) && (!value.current || (typeof value.current.productId === 'string' && typeof value.current.qty === 'string' && /^\d{0,7}$/.test(value.current.qty) && Number.isSafeInteger(value.current.expectedQty))) && (value.scan === undefined || typeof value.scan === 'string') && Number.isInteger(value.version)) local = value; } catch { /* Server copy remains available. */ }
    if (local && getDB().stockDocs.some(d => d.quickEntryDraftId === local!.id && d.authorId === actorId)) { try { localStorage.removeItem(key); } catch { /* Ignore blocked storage. */ } local = undefined; }
    const server = getDB().quickEntryDrafts?.find(d => d.actorId === actorId && (!local || d.id === local.id));
    if (server && (!local || content(server) === content(local))) return server;
    return local ?? server ?? { id: crypto.randomUUID(), version: 0, lines: [], scan: '' };
  });
  const ref = useRef(draft); ref.current = draft;
  const lastSaved = useRef('');
  const running = useRef<Promise<boolean> | null>(null);
  const pending = useRef<QuickDraft | null>(null);
  const finished = useRef(false);
  const writeLocal = (d: QuickDraft) => { try { localStorage.setItem(key, JSON.stringify(d)); setStorageError(''); } catch { setStorageError('Не удалось сохранить копию на устройстве. Дождитесь сохранения на сервере перед закрытием.'); } };
  const update = (fn: (d: QuickDraft) => QuickDraft) => { const next = fn(ref.current); ref.current = next; writeLocal(next); setDraft(next); };
  const persist = (): Promise<boolean> => {
    if (finished.current) return Promise.resolve(true);
    if (running.current) return running.current;
    const task = (async () => {
      while (!finished.current && (pending.current || lastSaved.current !== content(ref.current))) {
        const snapshot = pending.current ?? structuredClone(ref.current);
        pending.current = snapshot;
        setStatus('Сохраняем черновик…');
        const r = await act('stock.quickDraft.save', { draftId: snapshot.id, expectedVersion: snapshot.version, lines: snapshot.lines, current: snapshot.current, scan: snapshot.scan || '' }, actorId);
        if (!mounted.current) return false;
        if (!r.ok) { setError(r.error); setStatus('Черновик пока только на этом устройстве'); return false; }
        pending.current = null;
        const saved = getDB().quickEntryDrafts?.find(d => d.id === snapshot.id);
        if (!saved) { setError('Не удалось проверить сохранение черновика'); return false; }
        lastSaved.current = content(snapshot);
        update(d => ({ ...d, version: saved.version }));
        setError(''); setStatus('Черновик сохранён на сервере');
      }
      return true;
    })();
    running.current = task;
    void task.finally(() => { running.current = null; });
    return task;
  };
  const fingerprint = content(draft);
  useEffect(() => {
    writeLocal(ref.current);
    const timer = window.setTimeout(() => { void persist(); }, 800);
    return () => clearTimeout(timer);
  }, [fingerprint]);
  const clear = () => { finished.current = true; try { localStorage.removeItem(key); } catch { /* Server remains authoritative. */ } };
  const keepLocal = async () => {
    if (running.current) await running.current;
    const saved = getDB().quickEntryDrafts?.find(d => d.id === ref.current.id && d.actorId === actorId);
    if (!saved) { setError('Серверный черновик не найден. Обновите страницу и проверьте журнал склада.'); return; }
    if (!window.confirm('Сохранить черновик этого устройства вместо серверного? Изменения из другого окна будут заменены. Остатки склада пока не изменятся.')) return;
    pending.current = null; lastSaved.current = ''; update(d => ({ ...d, version: saved.version }));
    await persist();
  };
  const reloadServer = () => {
    const saved = getDB().quickEntryDrafts?.find(d => d.id === ref.current.id && d.actorId === actorId);
    if (!saved) { setError('На сервере этот черновик не найден. Обновите страницу и проверьте журнал склада.'); return; }
    if (!window.confirm('Заменить черновик на этом устройстве серверной версией? Несохранённые изменения этого окна будут заменены.')) return;
    pending.current = null; lastSaved.current = content(saved); update(() => saved); setError(''); setStatus('Открыт черновик с сервера');
  };
  return { draft, update, persist, clear, reloadServer, keepLocal, status, error, storageError, ref };
}
