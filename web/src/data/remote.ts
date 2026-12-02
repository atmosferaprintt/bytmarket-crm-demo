import { useSyncExternalStore } from 'react';
import type { DB, ID } from './types';

export const isServerMode = import.meta.env.VITE_API_MODE === 'server';
export type RemoteStatus = { state: 'loading' | 'saved' | 'saving' | 'disconnected' | 'unauthenticated'; error?: string; ownerId?: string; hasPending?: boolean; hasSnapshot?: boolean };
export type OperationResult = { ok: true; id?: ID; info?: string } | { ok: false; error: string };
type Session = { login?: string; authenticated: boolean; csrfToken?: string; ownerId?: string };
type Snapshot = { db: DB; revision: number };
type Pending = { type: string; payload: unknown; requestId: string; expectedRevision: number; fingerprint: string };
let status: RemoteStatus = { state: 'loading' };
let snapshot: Snapshot | null = null;
let csrfToken = '';
let pending: Pending | null = null;
let pendingOwner: string | undefined;
let sending = false;
let refreshing = false;
let generation = 0;
const listeners = new Set<() => void>();
const dbListeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const getRemoteStatus = () => status;
export function useRemoteStatus(): RemoteStatus { return useSyncExternalStore(subscribe, getRemoteStatus, getRemoteStatus); }
export function subscribeRemoteDB(fn: () => void): () => void { dbListeners.add(fn); return () => { dbListeners.delete(fn); }; }
function setStatus(next: RemoteStatus) { status = { ownerId: status.ownerId, ...next, hasPending: pending !== null, hasSnapshot: snapshot !== null }; for (const fn of listeners) fn(); }
const PENDING_KEY = 'bytmarket-server-pending';
function rememberPending() {
  try {
    if (pending) sessionStorage.setItem(PENDING_KEY, JSON.stringify({ ownerId: pendingOwner, operation: pending }));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch { /* A blocked browser storage does not become an authoritative database. */ }
}
function restorePending(ownerId: string | undefined) {
  if (pending && pendingOwner === ownerId) return;
  pending = null;
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    const op = saved.operation;
    if (saved.ownerId === ownerId && typeof op?.type === 'string' && typeof op.requestId === 'string' && Number.isInteger(op.expectedRevision) && op.fingerprint === JSON.stringify({ type: op.type, payload: op.payload })) { pending = op; pendingOwner = ownerId; }
  } catch { /* No operation is reconstructed from malformed browser data. */ }
}
function accept(next: Snapshot) {
  if (!next.db || !Number.isInteger(next.revision)) throw new Error('Некорректный ответ сервера');
  if (snapshot && next.revision < snapshot.revision) return;
  if (snapshot?.revision === next.revision && snapshot.db.meta.today >= next.db.meta.today) return;
  snapshot = next;
  for (const fn of dbListeners) fn();
}
export function getRemoteDB(): DB {
  if (!snapshot) throw new Error('Серверная база ещё не загружена');
  return snapshot.db;
}
class HttpError extends Error { constructor(public code: number, message: string, public body?: Partial<Snapshot>) { super(message); } }
async function request(path: string, body?: unknown, timeoutMs = 15000): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`/api/${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new HttpError(response.status, data.error || 'Сервер отклонил запрос', data);
    return data;
  } finally { clearTimeout(timeout); }
}
function failed(error: unknown): string {
  const message = error instanceof HttpError ? error.message : 'Нет связи с сервером. Проверьте соединение и повторите действие.';
  setStatus({ state: error instanceof HttpError && error.code === 401 ? 'unauthenticated' : 'disconnected', error: message });
  return message;
}
export async function bootstrapRemote(): Promise<Session> {
  if (!isServerMode) return { authenticated: true };
  const current = ++generation;
  setStatus({ state: 'loading' });
  try {
    const session: Session = await request('session');
    if (current !== generation) return { authenticated: false };
    if (!session.authenticated) {
      snapshot = null; csrfToken = '';
      setStatus({ state: 'unauthenticated', ownerId: undefined });
      return session;
    }
    csrfToken = session.csrfToken || '';
    const next = await request('state');
    if (current !== generation) return { authenticated: false };
    accept(next);
    restorePending(session.ownerId);
    setStatus({ state: pending ? 'disconnected' : 'saved', ownerId: session.ownerId, ...(pending ? { error: 'Проверьте сохранение предыдущей операции' } : {}) });
    return session;
  } catch (error) { if (current === generation) failed(error); throw error; }
}
export async function loginRemote(login: string, password: string): Promise<Session> {
  try { await request('login', { login, password }); return await bootstrapRemote(); }
  catch (error) { failed(error); throw error; }
}
export async function logoutRemote(): Promise<void> {
  try {
    await request('logout', {});
    generation++; snapshot = null; csrfToken = '';
    // Keep an uncertain command in sessionStorage so the same owner can resolve it after signing in.
    setStatus({ state: 'unauthenticated', ownerId: undefined });
  } catch (error) { failed(error); throw error; }
}
export async function refreshRemote(): Promise<void> {
  if (!isServerMode || !csrfToken || refreshing || sending) return;
  refreshing = true;
  const current = generation;
  try {
    const head: { revision: number; today: string } = await request('revision');
    if (current !== generation) return;
    if (!Number.isInteger(head.revision) || typeof head.today !== 'string') throw new Error('Некорректная версия базы сервера');
    if (!snapshot || head.revision !== snapshot.revision || head.today !== snapshot.db.meta.today) {
      const next = await request('state');
      if (current !== generation) return;
      accept(next);
    }
    if (!pending && !sending) setStatus({ state: 'saved' });
  } catch (error) { if (current === generation) failed(error); }
  finally { refreshing = false; }
}
export function startRemotePolling(): () => void {
  if (!isServerMode || typeof document === 'undefined') return () => {};
  const refresh = () => { if (document.visibilityState !== 'hidden') void refreshRemote(); };
  const timer = setInterval(refresh, 2000);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  return () => { clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
}
export async function dispatchRemote(type: string, payload: unknown): Promise<OperationResult> {
  if (!snapshot || !csrfToken) return { ok: false, error: 'Войдите в CRM и дождитесь загрузки базы' };
  if (sending) return { ok: false, error: 'Предыдущая операция ещё сохраняется' };
  let clean: unknown; let fingerprint: string;
  try { clean = payload === undefined ? null : JSON.parse(JSON.stringify(payload)); fingerprint = JSON.stringify({ type, payload: clean }); }
  catch { return { ok: false, error: 'Данные операции не удалось сохранить' }; }
  if (pending && pending.fingerprint !== fingerprint) return { ok: false, error: 'Результат предыдущей операции неизвестен. Повторите её с теми же данными для проверки сохранения.' };
  pending ??= { type, payload: clean, requestId: crypto.randomUUID(), expectedRevision: snapshot.revision, fingerprint };
  pendingOwner = status.ownerId;
  rememberPending();
  const operation = pending;
  const current = generation;
  sending = true;
  setStatus({ state: 'saving' });
  try {
    const { fingerprint: _, ...body } = operation;
    const result = await request('operations', body);
    if (current !== generation) return { ok: false, error: 'Сессия изменилась. Войдите и проверьте результат операции.' };
    if (result.ok !== true) throw new Error('Некорректный ответ операции');
    accept(result);
    pending = null;
    rememberPending();
    setStatus({ state: 'saved' });
    return { ok: true, id: result.id ?? result.result?.id, info: result.info ?? result.result?.info };
  } catch (error) {
    if (current !== generation) return { ok: false, error: 'Сессия изменилась' };
    // Authentication can fail before deduplication checks an earlier, committed request.
    // Keep its exact identity so logging in again cannot turn a lost reply into a duplicate.
    if (error instanceof HttpError && (error.code === 401 || error.code === 403)) {
      csrfToken = '';
      setStatus({ state: 'unauthenticated', error: error.message });
      return { ok: false, error: error.message };
    }
    if (error instanceof HttpError && error.code < 500) {
      pending = null;
      rememberPending();
      if (error.body?.db && typeof error.body.revision === 'number') accept(error.body as Snapshot);
      if (error.code === 409) {
        // Refresh even when a server's conflict response does not contain a snapshot.
        try {
          const next = await request('state');
          if (current !== generation) return { ok: false, error: 'Сессия изменилась' };
          accept(next);
        } catch (refreshError) {
          if (current === generation) failed(refreshError);
          return { ok: false, error: 'Данные изменились; обновить базу не удалось. Повторите после восстановления связи.' };
        }
        setStatus({ state: 'saved' });
        return { ok: false, error: 'Данные изменились в другом окне. База обновлена; проверьте данные и повторите действие.' };
      }
      if (error.code !== 401) { setStatus({ state: 'saved' }); return { ok: false, error: error.message }; }
    }
    return { ok: false, error: failed(error) + (pending ? ' Результат операции неизвестен. Повторите с теми же данными - повторного проведения не будет.' : '') };
  } finally { sending = false; }
}

/** Resolve a lost response using the original request ID, without rebuilding a form payload. */
export async function retryPendingRemote(): Promise<OperationResult> {
  if (!pending) return { ok: false, error: 'Нет операции, ожидающей проверки' };
  return dispatchRemote(pending.type, pending.payload);
}

export async function getAccountLogin(): Promise<string> { return (await request('session')).login || ''; }
export async function updateAccount(input: { login: string; currentPassword: string; newPassword: string }): Promise<void> {
  if (sending || pending) throw new Error('Дождитесь сохранения предыдущего действия');
  const result: Session = await request('account', input);
  csrfToken = result.csrfToken || '';
}

export type InvoiceExtract = { text: string; rows: { name: string; barcode?: string; quantity?: number; price?: number }[]; warnings: string[] };
export async function extractInvoiceFile(file: File): Promise<InvoiceExtract> {
  if (file.size > 10 * 1024 * 1024) throw new Error('Файл должен быть не больше 10 МБ');
  const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Не удалось прочитать файл')); reader.readAsDataURL(file); });
  return request('invoice-extract', { name: file.name, base64 }, 90000);
}
