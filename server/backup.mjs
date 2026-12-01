import { DatabaseSync, backup } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chmodSync, existsSync } from 'node:fs';
const source = process.env.CRM_DATABASE ?? resolve(fileURLToPath(new URL('.', import.meta.url)), 'data/bytmarket.sqlite');
const destination = process.env.CRM_BACKUP_DESTINATION;
if (!destination || existsSync(destination)) throw new Error('CRM_BACKUP_DESTINATION must name a new protected backup file');
const sql = new DatabaseSync(source, { readOnly: true });
try { await backup(sql, destination); chmodSync(destination, 0o600); console.log('Consistent database backup created.'); }
finally { sql.close(); }
