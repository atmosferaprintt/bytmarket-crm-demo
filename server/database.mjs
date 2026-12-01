import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { emptyBusiness, OWNER_ID, applyOp, ops, OpError } from './.build/core.mjs';
import { hashPassword, digest } from './auth.mjs';
import { businessNow, businessToday } from './time.mjs';

export async function openDatabase(path, { login, password, production = false } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  sql.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS business (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (login TEXT PRIMARY KEY, actor_id TEXT NOT NULL, password_hash TEXT NOT NULL, production_ready INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, login TEXT NOT NULL REFERENCES users(login), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS requests (actor_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(actor_id,request_id));
    CREATE TABLE IF NOT EXISTS operations (revision INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS login_limits (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);`);
  try {
    if (!sql.prepare('SELECT 1 FROM users LIMIT 1').get()) {
      if (typeof login !== 'string' || !login.trim() || typeof password !== 'string' || !password) throw new Error('Set CRM_OWNER_LOGIN and CRM_OWNER_PASSWORD for first startup');
      if (production && (password.length < 16 || !/[A-Za-zА-Яа-я]/u.test(password) || !/\d/.test(password))) throw new Error('Production bootstrap password must contain at least 16 characters, letters and digits');
      const hash = await hashPassword(password);
      sql.exec('BEGIN IMMEDIATE');
      try {
        sql.prepare('INSERT INTO users(login,actor_id,password_hash,production_ready) VALUES(?,?,?,?)').run(login.trim(), OWNER_ID, hash, password.length >= 16 && /[A-Za-zА-Яа-я]/u.test(password) && /\d/.test(password) ? 1 : 0);
        sql.prepare('INSERT INTO business(id,revision,state) VALUES(1,0,?)').run(JSON.stringify(emptyBusiness(businessToday())));
        sql.exec('COMMIT');
      } catch (error) { sql.exec('ROLLBACK'); throw error; }
    }
    if (production && sql.prepare('SELECT 1 FROM users WHERE production_ready=0 LIMIT 1').get()) throw new Error('Rotate the local owner password before production startup');
  } catch (error) { sql.close(); throw error; }
  // Compact snapshots produced by the first local server build, preserving the exact result.
  for (const row of sql.prepare('SELECT actor_id,request_id,response FROM requests').iterate()) {
    const response = JSON.parse(row.response);
    if (response.db) sql.prepare('UPDATE requests SET response=? WHERE actor_id=? AND request_id=?').run(JSON.stringify({ result: response.result, revision: response.revision }), row.actor_id, row.request_id);
  }
  const state = () => {
    const row = sql.prepare('SELECT revision,state FROM business WHERE id=1').get();
    const db = JSON.parse(row.state);
    db.meta.today = businessToday();
    return { db, revision: row.revision };
  };
  const operation = (actorId, input) => {
    if (!input || typeof input.type !== 'string' || !Object.hasOwn(ops, input.type)) return { status: 400, body: { ok: false, error: 'Неизвестная операция' } };
    if (['chat.send', 'settings.whatsapp', 'employee.create', 'employee.update'].includes(input.type)) return { status: 422, body: { ok: false, error: input.type.startsWith('employee.') ? 'Сейчас доступна только учётная запись владельца. Создание сотрудников пока не подключено' : 'Внешний сервис не подключён' } };
    if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) return { status: 400, body: { ok: false, error: 'Неверный идентификатор запроса или версия данных' } };
    const fingerprint = digest(JSON.stringify([input.type, input.payload ?? null]));
    sql.exec('BEGIN IMMEDIATE');
    try {
      const prior = sql.prepare('SELECT fingerprint,response FROM requests WHERE actor_id=? AND request_id=?').get(actorId, input.requestId);
      if (prior) {
        sql.exec('COMMIT');
        const original = JSON.parse(prior.response);
        return prior.fingerprint === fingerprint ? { status: 200, body: { ok: true, ...original.result, result: original.result, operationRevision: original.revision, ...state() } } : { status: 409, body: { ok: false, error: 'Идентификатор запроса уже использован для другого действия', ...state() } };
      }
      const current = state();
      if (current.revision !== input.expectedRevision) {
        sql.exec('COMMIT');
        return { status: 409, body: { ok: false, error: 'Данные изменились на другом устройстве. Проверьте обновлённое состояние и повторите действие', ...current } };
      }
      const at = businessNow();
      // Each request works on a fresh detached snapshot. A failed reducer never reaches SQLite.
      const result = applyOp(current.db, input.type, input.payload, { actorId, at });
      const revision = current.revision + 1;
      const response = { ok: true, ...result, result, db: current.db, revision, operationRevision: revision };
      sql.prepare('UPDATE business SET revision=?,state=? WHERE id=1').run(revision, JSON.stringify(current.db));
      sql.prepare('INSERT INTO operations(revision,actor_id,type,payload,at) VALUES(?,?,?,?,?)').run(revision, actorId, input.type, JSON.stringify(input.payload ?? null), at);
      sql.prepare('INSERT INTO requests(actor_id,request_id,fingerprint,response,created) VALUES(?,?,?,?,?)').run(actorId, input.requestId, fingerprint, JSON.stringify({ result, revision }), at);
      sql.exec('COMMIT');
      return { status: 200, body: response };
    } catch (error) {
      sql.exec('ROLLBACK');
      if (error instanceof OpError) return { status: 422, body: { ok: false, error: error.message } };
      throw error;
    }
  };
  const revision = () => ({ revision: sql.prepare('SELECT revision FROM business WHERE id=1').get().revision, today: businessToday() });
  return { sql, state, revision, operation, close: () => sql.close() };
}
