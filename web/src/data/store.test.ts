import { readFileSync } from 'node:fs';
/* Хранилище: dispatch, журнал в localStorage, проигрывание после перезагрузки, сброс, время демо. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'bytmarket-demo-v2-ops';
// текущая версия данных читается из store.ts, чтобы тест не ломался при её смене
const CURRENT_VERSION = /DATA_VERSION = '([^']+)'/.exec(readFileSync(new URL('./store.ts', import.meta.url), 'utf8'))![1];

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string): string | null {
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
  clear(): void {
    this.data.clear();
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  get length(): number {
    return this.data.size;
  }
}

let mem: MemoryStorage;

beforeEach(() => {
  mem = new MemoryStorage();
  vi.stubGlobal('localStorage', mem);
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('серверное хранилище', () => {
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  it('серверные часы показывают время Астрахани и переходят на следующие сутки в 20:00 UTC', async () => {
    vi.stubEnv('VITE_API_MODE', 'server');
    vi.useFakeTimers();
    const store = await import('./store');
    vi.setSystemTime(new Date('2026-12-01T12:46:00Z'));
    expect(store.nowDemo()).toBe('2026-12-01T16:46');
    vi.setSystemTime(new Date('2026-12-01T19:59:59Z'));
    expect(store.nowDemo()).toBe('2026-12-01T23:59');
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'));
    expect(store.nowDemo()).toBe('2026-12-02T00:00');
  });
  async function setup() {
    vi.stubEnv('VITE_API_MODE', 'server');
    vi.stubGlobal('sessionStorage', new MemoryStorage());
    const { generate, DEFAULT_SEED } = await import('./generate');
    const initial = generate(DEFAULT_SEED);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ authenticated: true, csrfToken: 'test-csrf', ownerId: 'e-gadzhiev' }))
      .mockResolvedValueOnce(response({ db: initial, revision: 1 }));
    vi.stubGlobal('fetch', fetcher);
    const remote = await import('./remote');
    const store = await import('./store');
    await remote.bootstrapRemote();
    return { remote, store, fetcher, initial };
  }

  it('не генерирует демо при сбое сервера и не использует localStorage как базу', async () => {
    vi.stubEnv('VITE_API_MODE', 'server');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const remote = await import('./remote');
    const store = await import('./store');
    await expect(remote.bootstrapRemote()).rejects.toThrow('offline');
    expect(() => store.getDB()).toThrow('ещё не загружена');
    expect(remote.getRemoteStatus().state).toBe('disconnected');
    expect(store.dispatch('task.create', {}, 'e-gadzhiev').ok).toBe(false);
    expect(mem.length).toBe(0);
  });

  it('меняет базу только после ответа сервера, передаёт CSRF и revision', async () => {
    const { remote, store, fetcher, initial } = await setup();
    const previous = store.getDB();
    let finish!: (value: Response) => void;
    fetcher.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    const operation = store.dispatchAsync('task.create', { title: 'Серверная задача' }, 'ignored-client-actor');
    expect(store.getDB()).toBe(previous);
    expect(remote.getRemoteStatus().state).toBe('saving');
    const request = fetcher.mock.calls[2][1];
    expect(request.headers['X-CSRF-Token']).toBe('test-csrf');
    expect(JSON.parse(request.body)).toMatchObject({ expectedRevision: 1, type: 'task.create' });
    expect(JSON.parse(request.body).actorId).toBeUndefined();
    finish(response({ ok: true, result: { id: 'server-task' }, db: initial, revision: 2 }));
    await expect(operation).resolves.toMatchObject({ ok: true, id: 'server-task' });
    expect(store.getDB()).not.toBe(previous);
    expect(remote.getRemoteStatus().state).toBe('saved');
    expect(mem.length).toBe(0);
  });

  it('после потерянного ответа повторяет исходный requestId даже после перезагрузки', async () => {
    const { remote, store, fetcher, initial } = await setup();
    fetcher.mockRejectedValueOnce(new Error('response lost'));
    const first = await store.dispatchAsync('task.create', { title: 'Один раз' }, 'e-gadzhiev');
    expect(first.ok).toBe(false);
    const originalBody = fetcher.mock.calls[2][1].body;
    expect(remote.getRemoteStatus().hasPending).toBe(true);
    expect((await store.dispatchAsync('task.create', { title: 'Другая' }, 'e-gadzhiev')).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
    vi.resetModules();
    fetcher.mockResolvedValueOnce(response({ authenticated: true, csrfToken: 'new-csrf', ownerId: 'e-gadzhiev' }))
      .mockResolvedValueOnce(response({ db: initial, revision: 2 }))
      .mockResolvedValueOnce(response({ ok: true, id: 'already-created', db: initial, revision: 2 }));
    const reloaded = await import('./remote');
    await reloaded.bootstrapRemote();
    expect(reloaded.getRemoteStatus().hasPending).toBe(true);
    await expect(reloaded.retryPendingRemote()).resolves.toMatchObject({ ok: true, id: 'already-created' });
    expect(fetcher.mock.calls[5][1].body).toBe(originalBody);
    expect(reloaded.getRemoteStatus().hasPending).toBe(false);
  });

  it('конфликт обновляет базу без автоматического повторного проведения', async () => {
    const { store, remote, fetcher, initial } = await setup();
    fetcher.mockResolvedValueOnce(response({ ok: false, error: 'Conflict', db: initial, revision: 2 }, 409))
      .mockResolvedValueOnce(response({ db: initial, revision: 3 }));
    const result = await store.dispatchAsync('task.create', { title: 'Конфликт' }, 'e-gadzhiev');
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('База обновлена') });
    expect(fetcher.mock.calls.filter(call => call[0] === '/api/operations')).toHaveLength(1);
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'saved', hasPending: false });
    fetcher.mockResolvedValueOnce(response({ ok: true, db: initial, revision: 4 }));
    await store.dispatchAsync('task.create', { title: 'Проверено' }, 'e-gadzhiev');
    expect(JSON.parse(fetcher.mock.calls[4][1].body).expectedRevision).toBe(3);
  });

  it('опрос неизменённой версии не загружает всю базу; новая версия и новый день загружают', async () => {
    const { remote, store, fetcher, initial } = await setup();
    const before = store.getDB();
    fetcher.mockResolvedValueOnce(response({ revision: 1, today: initial.meta.today }));
    await remote.refreshRemote();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2][0]).toBe('/api/revision');
    expect(store.getDB()).toBe(before);
    fetcher.mockResolvedValueOnce(response({ revision: 2, today: initial.meta.today }))
      .mockResolvedValueOnce(response({ db: initial, revision: 2 }));
    await remote.refreshRemote();
    expect(fetcher.mock.calls[4][0]).toBe('/api/state');
    expect(store.getDB()).not.toBe(before);
    const tomorrow = { ...initial, meta: { ...initial.meta, today: '2030-01-01' } };
    fetcher.mockResolvedValueOnce(response({ revision: 2, today: tomorrow.meta.today }))
      .mockResolvedValueOnce(response({ db: tomorrow, revision: 2 }));
    await remote.refreshRemote();
    expect(store.getDB().meta.today).toBe('2030-01-01');
  });

  it('опрос версии не скрывает неопределённую операцию', async () => {
    const { remote, store, fetcher, initial } = await setup();
    fetcher.mockRejectedValueOnce(new Error('lost'));
    await store.dispatchAsync('task.create', { title: 'Проверить результат' }, 'e-gadzhiev');
    fetcher.mockResolvedValueOnce(response({ revision: 1, today: initial.meta.today }));
    await remote.refreshRemote();
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'disconnected', hasPending: true });
  });

  it('logout и повторный вход сохраняют requestId неизвестной операции и корректный флаг загрузки', async () => {
    const { remote, store, fetcher, initial } = await setup();
    fetcher.mockRejectedValueOnce(new Error('lost response'));
    await store.dispatchAsync('task.create', { title: 'Не потерять' }, 'e-gadzhiev');
    const original = fetcher.mock.calls[2][1].body;
    fetcher.mockResolvedValueOnce(response({ authenticated: false }));
    await remote.logoutRemote();
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'unauthenticated', hasSnapshot: false, hasPending: true });
    expect(() => store.getDB()).toThrow();
    fetcher.mockResolvedValueOnce(response({ authenticated: true }))
      .mockResolvedValueOnce(response({ authenticated: true, csrfToken: 'new-token', ownerId: 'e-gadzhiev' }))
      .mockResolvedValueOnce(response({ db: initial, revision: 2 }))
      .mockResolvedValueOnce(response({ ok: true, id: 'committed', db: initial, revision: 2 }));
    await remote.loginRemote('owner', 'test');
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'disconnected', hasSnapshot: true, hasPending: true });
    await expect(remote.retryPendingRemote()).resolves.toMatchObject({ ok: true, id: 'committed' });
    expect(fetcher.mock.calls[7][1].body).toBe(original);
  });

  it.each([401, 403])('отказ сессии %i при проверке не удаляет исходную неизвестную операцию', async code => {
    const { remote, store, fetcher, initial } = await setup();
    fetcher.mockRejectedValueOnce(new Error('lost response'));
    await store.dispatchAsync('task.create', { title: 'Сохранено до истечения сессии' }, 'e-gadzhiev');
    const original = fetcher.mock.calls[2][1].body;
    fetcher.mockResolvedValueOnce(response({ error: 'Сессия истекла' }, code));
    await remote.retryPendingRemote();
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'unauthenticated', hasPending: true });
    fetcher.mockResolvedValueOnce(response({ authenticated: true }))
      .mockResolvedValueOnce(response({ authenticated: true, csrfToken: 'fresh', ownerId: 'e-gadzhiev' }))
      .mockResolvedValueOnce(response({ db: initial, revision: 2 }))
      .mockResolvedValueOnce(response({ ok: true, db: initial, revision: 2 }));
    await remote.loginRemote('owner', 'test');
    await remote.retryPendingRemote();
    expect(fetcher.mock.calls[7][1].body).toBe(original);
  });

  it('поздний ответ операции прошлого дня не откатывает обновлённую дату', async () => {
    const { remote, store, fetcher, initial } = await setup();
    fetcher.mockRejectedValueOnce(new Error('lost response'));
    await store.dispatchAsync('task.create', { title: 'Вчера' }, 'e-gadzhiev');
    const tomorrow = { ...initial, meta: { ...initial.meta, today: '2030-01-01' } };
    fetcher.mockResolvedValueOnce(response({ revision: 2, today: tomorrow.meta.today }))
      .mockResolvedValueOnce(response({ db: tomorrow, revision: 2 }));
    await remote.refreshRemote();
    fetcher.mockResolvedValueOnce(response({ ok: true, db: initial, revision: 2 }));
    await remote.retryPendingRemote();
    expect(store.getDB().meta.today).toBe(tomorrow.meta.today);
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'saved', hasPending: false });
  });

  it('позднее обновление после конфликта не возвращает базу на экран после logout', async () => {
    const { remote, store, fetcher, initial } = await setup();
    let finish!: (r: Response) => void;
    let started!: () => void;
    const waiting = new Promise<void>(r => { started = r; });
    fetcher.mockResolvedValueOnce(response({ error: 'conflict' }, 409))
      .mockImplementationOnce(() => { started(); return new Promise<Response>(r => { finish = r; }); });
    const write = store.dispatchAsync('task.create', { title: 'Конфликт' }, 'e-gadzhiev');
    await waiting;
    fetcher.mockResolvedValueOnce(response({ authenticated: false }));
    await remote.logoutRemote();
    finish(response({ db: initial, revision: 2 }));
    await write;
    expect(remote.getRemoteStatus()).toMatchObject({ state: 'unauthenticated', hasSnapshot: false });
    expect(() => store.getDB()).toThrow();
  });
});

describe('store', () => {
  it('dispatch меняет базу, пишет журнал, а после перезагрузки журнал проигрывается', async () => {
    const store = await import('./store');
    const db = store.getDB();
    const tasks = db.tasks.length;
    const r = store.dispatch('task.create', { title: 'Проверить витрину', assigneeId: 'e-kurbanova', due: db.meta.today }, 'e-gadzhiev');
    expect(r.ok).toBe(true);
    expect(store.getDB().tasks.length).toBe(tasks + 1);
    expect(store.getDB()).not.toBe(db); // новая версия — новый корень для React
    const saved = JSON.parse(mem.getItem(KEY)!);
    expect(saved.v).toBe(store.DATA_VERSION);
    expect(saved.ops).toHaveLength(1);
    expect(saved.ops[0]).toMatchObject({ type: 'task.create', actorId: 'e-gadzhiev', workflowVersion: 2 });

    vi.resetModules();
    const again = await import('./store');
    const db2 = again.getDB();
    expect(db2.tasks.length).toBe(tasks + 1);
    expect(db2.tasks[db2.tasks.length - 1].title).toBe('Проверить витрину');
  });

  it('старое подтверждение сборки воспроизводится без удаления истории', async () => {
    const store = await import('./store');
    const order = store.getDB().orders.find(o => o.state === 'confirmed' && o.pick === 'picking' && o.ship === 'none')!;
    expect(order).toBeTruthy();
    mem.setItem(KEY, JSON.stringify({v: CURRENT_VERSION, ops: [{type: 'order.pick', payload: {orderId: order.id, stage: 'picked'}, actorId: 'e-gadzhiev', at: '2026-11-05T15:00'}]}));
    vi.resetModules();
    const reloaded = await import('./store');
    expect(reloaded.getDB().orders.find(o => o.id === order.id)?.pick).toBe('picked');
    expect(JSON.parse(mem.getItem(KEY)!).ops).toHaveLength(1);
  });

  it('ошибка правила возвращается текстом и не попадает в журнал', async () => {
    const store = await import('./store');
    const r = store.dispatch('shift.open', {}, 'e-alieva');
    expect(r).toEqual({ ok: false, error: expect.stringContaining('Смена уже открыта') });
    expect(mem.getItem(KEY)).toBeNull();
    const bad = store.dispatch('order.confirm', { orderId: 'нет-такого' }, 'e-omarov');
    expect(bad.ok).toBe(false);
  });

  it('повтор с тем же ключом через dispatch не создаёт второй платёж', async () => {
    const store = await import('./store');
    const db = store.getDB();
    const client = db.clients.find((c) => c.segment !== 'retail')!;
    const n = db.payments.length;
    const payload = { clientId: client.id, amount: 1500, method: 'cash', idempotencyKey: 'store-pay-1' };
    const a = store.dispatch('payment.client', payload, 'e-omarov');
    const b = store.dispatch('payment.client', payload, 'e-omarov');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(b.id).toBe(a.id);
    expect(store.getDB().payments.length).toBe(n + 1);
  });

  it('сломанная запись журнала пропускается с предупреждением', async () => {
    mem.setItem(
      KEY,
      JSON.stringify({ v: CURRENT_VERSION, ops: [
        { type: 'order.confirm', payload: { orderId: 'нет-такого' }, actorId: 'e-omarov', at: '2026-11-05T15:00' },
        { type: 'task.create', payload: { title: 'Живая задача', assigneeId: 'e-kurbanova', due: '2026-11-05' }, actorId: 'e-gadzhiev', at: '2026-11-05T15:01' },
        { мусор: true },
      ] }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = await import('./store');
    const db = store.getDB();
    expect(db.tasks.some((t) => t.title === 'Живая задача')).toBe(true);
    expect(warn).toHaveBeenCalled();
    expect(JSON.parse(mem.getItem(KEY)!).ops).toHaveLength(1);
    warn.mockRestore();
  });

  it('недоступный localStorage не ломает демо', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('нет доступа');
      },
      setItem: () => {
        throw new Error('нет доступа');
      },
      removeItem: () => {
        throw new Error('нет доступа');
      },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = await import('./store');
    const r = store.dispatch('task.create', { title: 'Без хранилища', assigneeId: 'e-kurbanova', due: '2026-11-05' }, 'e-gadzhiev');
    expect(r.ok).toBe(true);
    warn.mockRestore();
  });

  it('resetDemo стирает журнал и возвращает исходную базу', async () => {
    const store = await import('./store');
    const tasks = store.getDB().tasks.length;
    store.dispatch('task.create', { title: 'Временная', assigneeId: 'e-kurbanova', due: '2026-11-05' }, 'e-gadzhiev');
    const v = store.useDBVersion.length; // хук не вызываем вне React — только проверяем, что он есть
    expect(typeof v).toBe('number');
    store.resetDemo();
    expect(store.getDB().tasks.length).toBe(tasks);
    expect(mem.getItem(KEY)).toBeNull();
  });

  it('nowDemo: сегодняшняя дата демо и время между 14:05 и 20:55', async () => {
    const store = await import('./store');
    const now = store.nowDemo();
    expect(now.startsWith(store.getDB().meta.today + 'T')).toBe(true);
    const t = now.slice(11);
    expect(t >= '14:05' && t <= '20:55').toBe(true);
  });
});

describe('версия данных', () => {
  it('журнал от другой версии генератора не применяется', async () => {
    vi.resetModules();
    mem.setItem(KEY, JSON.stringify({ v: 'старая', ops: [{ type: 'task.create', payload: { title: 'Из старой версии', assigneeId: 'e-kurbanova', due: '2026-11-05' }, actorId: 'e-gadzhiev', at: '2026-11-05T15:01' }] }));
    const store = await import('./store');
    expect(store.getDB().tasks.some((t) => t.title === 'Из старой версии')).toBe(false);
  });
});
