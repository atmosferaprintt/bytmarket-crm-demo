import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createApp } from './http.mjs';
const root = fileURLToPath(new URL('.', import.meta.url));
const production = process.env.NODE_ENV === 'production';
const host = process.env.CRM_HOST ?? '127.0.0.1';
if (!production && !['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Non-production server must bind to loopback; public deployment requires NODE_ENV=production');
const app = await createApp({
  database: process.env.CRM_DATABASE ?? resolve(root, 'data/bytmarket.sqlite'),
  login: process.env.CRM_OWNER_LOGIN, password: process.env.CRM_OWNER_PASSWORD,
  production, origin: process.env.CRM_PUBLIC_ORIGIN,
  staticDir: resolve(root, '../web/dist'),
});
await app.listen(Number(process.env.PORT ?? 3001), host);
console.log(`CRM listening on ${host}:${app.server.address().port}; persistent database ready`);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await app.close(); process.exit(0); });
