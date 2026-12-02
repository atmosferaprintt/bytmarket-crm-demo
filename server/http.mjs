import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { gzip as gzipCallback } from 'node:zlib';
import { promisify } from 'node:util';
import { extractInvoice } from './invoice-extract.mjs';
import { openDatabase } from './database.mjs';
import { token, digest, checkPassword, hashPassword } from './auth.mjs';

const MAX_BODY = 2 * 1024 * 1024;
const SESSION_MS = 12 * 60 * 60 * 1000;
const gzip = promisify(gzipCallback);
function acceptsGzip(header) {
  const encodings = new Map(String(header ?? '').toLowerCase().split(',').map(part => {
    const [name, ...parameters] = part.trim().split(';');
    const q = parameters.find(value => value.trim().startsWith('q='));
    const quality = q ? Number(q.trim().slice(2)) : 1;
    return [name.trim(), Number.isFinite(quality) && quality >= 0 && quality <= 1 ? quality : 0];
  }));
  return (encodings.get('gzip') ?? encodings.get('*') ?? 0) > 0;
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function body(req, limit = MAX_BODY) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Нужен JSON');
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'Запрос слишком большой');
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > limit) throw new HttpError(413, 'Запрос слишком большой'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Некорректный JSON'); }
}

export async function createApp(config) {
  const production = config.production === true;
  if (production && (!config.origin || new URL(config.origin).protocol !== 'https:')) throw new Error('Production CRM_PUBLIC_ORIGIN must be an HTTPS origin');
  const db = await openDatabase(config.database, { login: config.login, password: config.password, production });
  const dummyHash = await hashPassword(token());
  const cookieName = production ? '__Host-bytmarket' : 'bytmarket_session';
  const cookie = (value, age = SESSION_MS / 1000) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${production ? '; Secure' : ''}`;
  const send = async (req, res, status, data, headers = {}) => {
    let content = Buffer.from(JSON.stringify(data), 'utf8');
    const pathname = new URL(req.url ?? '/', 'http://internal').pathname;
    // Only business responses are eligible. Auth responses/tokens are never compressed.
    const compressible = pathname === '/api/state' || pathname === '/api/operations';
    if (compressible) res.setHeader('Vary', 'Accept-Encoding');
    if (compressible && content.length >= 1024 && acceptsGzip(req.headers['accept-encoding'])) {
      content = await gzip(content);
      res.setHeader('Content-Encoding', 'gzip');
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers, 'Content-Length': content.length });
    res.end(content);
  };
  const session = req => {
    const match = String(req.headers.cookie ?? '').split(';').map(x => x.trim()).find(x => x.startsWith(cookieName + '='));
    if (!match) return null;
    const raw = match.slice(cookieName.length + 1);
    if (!/^[a-f0-9]{64}$/.test(raw)) return null;
    return db.sql.prepare('SELECT s.token_hash,s.csrf,s.expires,u.actor_id,u.login FROM sessions s JOIN users u ON u.login=s.login WHERE s.token_hash=? AND s.expires>?').get(digest(raw), Date.now()) ?? null;
  };
  const limiter = (keys) => {
    const now = Date.now();
    db.sql.prepare('DELETE FROM login_limits WHERE expires<=?').run(now);
    if (keys.some(key => (db.sql.prepare('SELECT attempts FROM login_limits WHERE key=?').get(key)?.attempts ?? 0) >= 8)) throw new HttpError(429, 'Слишком много попыток входа. Повторите через 15 минут');
    for (const key of keys) db.sql.prepare('INSERT INTO login_limits(key,attempts,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1').run(key, now + 15 * 60 * 1000);
  };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    try {
      const pathname = new URL(req.url ?? '/', 'http://internal').pathname;
      if (pathname.startsWith('/api/')) {
        if (!['GET', 'POST'].includes(req.method)) throw new HttpError(405, 'Метод не поддерживается');
        if (req.method === 'POST') {
          const origin = config.origin ?? `http://127.0.0.1:${server.address().port}`;
          if (req.headers.origin !== origin) throw new HttpError(403, 'Недопустимый источник запроса');
          if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Недопустимый источник запроса');
        }
        if (pathname === '/api/session' && req.method === 'GET') {
          const s = session(req);
          return await send(req, res, 200, s ? { authenticated: true, csrfToken: s.csrf, ownerId: s.actor_id, login: s.login } : { authenticated: false });
        }
        if (pathname === '/api/login' && req.method === 'POST') {
          const input = await body(req);
          if (!input || typeof input.login !== 'string' || typeof input.password !== 'string' || input.login.length > 128 || input.password.length > 1024) throw new HttpError(400, 'Укажите логин и пароль');
          const login = input.login.trim();
          const keys = [`ip:${req.socket.remoteAddress}`, `login:${digest(login)}`];
          limiter(keys);
          const user = db.sql.prepare('SELECT * FROM users WHERE login=?').get(login);
          const valid = await checkPassword(input.password, user?.password_hash ?? dummyHash);
          if (!valid || !user || db.sql.prepare('SELECT password_hash FROM users WHERE login=?').get(login)?.password_hash !== user.password_hash) throw new HttpError(401, 'Неверный логин или пароль');
          for (const key of keys) db.sql.prepare('DELETE FROM login_limits WHERE key=?').run(key);
          const raw = token(), csrf = token();
          const previous = session(req);
          if (previous) db.sql.prepare('DELETE FROM sessions WHERE token_hash=?').run(previous.token_hash);
          db.sql.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
          db.sql.prepare('INSERT INTO sessions(token_hash,login,csrf,expires) VALUES(?,?,?,?)').run(digest(raw), user.login, csrf, Date.now() + SESSION_MS);
          return await send(req, res, 200, { authenticated: true, csrfToken: csrf, ownerId: user.actor_id }, { 'Set-Cookie': cookie(raw) });
        }
        const s = session(req);
        if (!s) throw new HttpError(401, 'Войдите в систему');
        if (req.method === 'POST' && req.headers['x-csrf-token'] !== s.csrf) throw new HttpError(403, 'Сессия изменилась. Обновите страницу');
        if (pathname === '/api/logout' && req.method === 'POST') {
          db.sql.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.token_hash);
          return await send(req, res, 200, { authenticated: false }, { 'Set-Cookie': cookie('', 0) });
        }
        if (pathname === '/api/invoice-extract' && req.method === 'POST') {
          if (s.actor_id !== 'owner') throw new HttpError(403, 'Доступно только владельцу');
          const input = await body(req, 15 * 1024 * 1024);
          try { return await send(req, res, 200, await extractInvoice(input)); }
          catch (error) { throw new HttpError(error.status || 422, error.message || 'Не удалось прочитать файл'); }
        }
        if (pathname === '/api/account' && req.method === 'POST') {
          if (s.actor_id !== 'owner') throw new HttpError(403, 'Доступно только владельцу');
          const input = await body(req);
          if (!input || typeof input.login !== 'string' || !/^[\p{L}\p{N}._-]{3,64}$/u.test(input.login.trim()) || typeof input.currentPassword !== 'string' || input.currentPassword.length > 1024 || (input.newPassword !== undefined && typeof input.newPassword !== 'string')) throw new HttpError(400, 'Логин: от 3 до 64 букв, цифр или знаков . _ -');
          const login = input.login.trim(), password = input.newPassword || '';
          if (password && (password.length < 16 || password.length > 128 || !/[a-zа-яё]/i.test(password) || !/\d/.test(password))) throw new HttpError(400, 'Пароль: от 16 до 128 символов, буквы и цифры');
          const keys = [`account:${s.actor_id}`, `account-ip:${req.socket.remoteAddress}`];
          limiter(keys);
          const user = db.sql.prepare('SELECT * FROM users WHERE login=?').get(s.login);
          if (!user || !await checkPassword(input.currentPassword, user.password_hash)) throw new HttpError(400, 'Текущий пароль неверный');
          const hash = password ? await hashPassword(password) : user.password_hash;
          const raw = token(), csrf = token();
          db.sql.exec('BEGIN IMMEDIATE');
          try {
            const current = session(req);
            const unchanged = db.sql.prepare('SELECT password_hash FROM users WHERE login=?').get(s.login);
            if (!current || current.csrf !== s.csrf || unchanged?.password_hash !== user.password_hash) throw new HttpError(409, 'Данные входа уже изменились. Войдите заново');
            if (login !== s.login && db.sql.prepare('SELECT 1 FROM users WHERE login=?').get(login)) throw new HttpError(409, 'Этот логин уже занят');
            db.sql.prepare('DELETE FROM sessions WHERE login=?').run(s.login);
            db.sql.prepare('UPDATE users SET login=?,password_hash=? WHERE login=?').run(login, hash, s.login);
            db.sql.prepare('INSERT INTO sessions(token_hash,login,csrf,expires) VALUES(?,?,?,?)').run(digest(raw), login, csrf, Date.now() + SESSION_MS);
            for (const key of keys) db.sql.prepare('DELETE FROM login_limits WHERE key=?').run(key);
            db.sql.exec('COMMIT');
          } catch (error) { db.sql.exec('ROLLBACK'); throw error; }
          return await send(req, res, 200, { authenticated: true, csrfToken: csrf, ownerId: s.actor_id, login }, { 'Set-Cookie': cookie(raw) });
        }
        if (pathname === '/api/state' && req.method === 'GET') return await send(req, res, 200, db.state());
        if (pathname === '/api/revision' && req.method === 'GET') return await send(req, res, 200, db.revision());
        if (pathname === '/api/operations' && req.method === 'POST') {
          const input = await body(req);
          const result = db.operation(s.actor_id, input);
          return await send(req, res, result.status, result.body);
        }
        throw new HttpError(404, 'Адрес не найден');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Метод не поддерживается');
      if (!config.staticDir) throw new HttpError(404, 'Интерфейс ещё не собран');
      const root = resolve(config.staticDir);
      let name;
      try { name = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'Неверный адрес'); }
      if (name.includes('\0') || name.split('/').some(part => part.startsWith('.'))) throw new HttpError(404, 'Адрес не найден');
      let file = resolve(root, '.' + name);
      if (file !== root && !file.startsWith(root + sep)) throw new HttpError(404, 'Адрес не найден');
      try { if (!(await stat(file)).isFile()) file = resolve(root, 'index.html'); }
      catch { if (extname(name)) throw new HttpError(404, 'Файл не найден'); file = resolve(root, 'index.html'); }
      const mime = MIME[extname(file)];
      if (!mime) throw new HttpError(404, 'Файл не найден');
      const content = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime });
      return res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('Server request failed:', error.message);
      if (!res.headersSent) await send(req, res, error.status ?? 500, { ok: false, error: error instanceof HttpError ? error.message : 'Не удалось выполнить действие. Данные не изменены' });
      else res.destroy();
    }
  });
  server.requestTimeout = 90000;
  server.headersTimeout = 10000;
  return {
    server,
    db,
    async listen(port = 3001, host = '127.0.0.1') { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); }); return `http://${host}:${server.address().port}`; },
    async close() { await new Promise(resolve => server.close(resolve)); db.close(); },
  };
}
