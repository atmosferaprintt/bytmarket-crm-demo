// Local administrator utility. No password command-line arguments or console output.
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.mjs';
const password = process.env.CRM_NEW_OWNER_PASSWORD;
if (typeof password !== 'string' || password.length < 16 || !/[A-Za-zА-Яа-я]/u.test(password) || !/\d/.test(password)) throw new Error('CRM_NEW_OWNER_PASSWORD must contain at least 16 characters, letters and digits');
const path = process.env.CRM_DATABASE ?? resolve(fileURLToPath(new URL('.', import.meta.url)), 'data/bytmarket.sqlite');
const sql = new DatabaseSync(path);
const hash = await hashPassword(password);
sql.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
try {
  const result = sql.prepare('UPDATE users SET password_hash=?,production_ready=1 WHERE actor_id=?').run(hash, 'owner');
  if (result.changes !== 1) throw new Error('Owner account not found');
  sql.exec('DELETE FROM sessions; COMMIT');
  console.log('Owner password rotated. Previous sessions revoked.');
} catch (error) { sql.exec('ROLLBACK'); throw error; }
finally { sql.close(); }
