import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BYTES = 10 * 1024 * 1024;
const extensions = new Set(['.jpg', '.jpeg', '.png', '.pdf', '.xls', '.xlsx', '.csv']);
let running = false;
const failure = (status, message) => Object.assign(new Error(message), { status });

/** Local-only draft extraction. Errors expose {status, message}; never writes business data. */
export async function extractInvoice({ name, base64 } = {}) {
  if (typeof name !== 'string' || !extensions.has(extname(name).toLowerCase())) {
    throw failure(415, 'Поддерживаются JPG, PNG, PDF, XLS, XLSX и CSV.');
  }
  if (typeof base64 !== 'string' || !base64.length || base64.length > Math.ceil(MAX_BYTES / 3) * 4) {
    throw failure(413, 'Файл пуст или превышает 10 МБ.');
  }
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw failure(400, 'Некорректное содержимое файла.');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64) throw failure(400, 'Некорректное содержимое файла.');
  if (!bytes.length || bytes.length > MAX_BYTES) throw failure(413, 'Файл пуст или превышает 10 МБ.');
  if (running) throw failure(429, 'Распознавание уже выполняется. Повторите попытку позже.');
  running = true;
  let directory;
  try {
    directory = await mkdtemp(join(tmpdir(), 'crm-invoice-'));
    const path = join(directory, `input${extname(name).toLowerCase()}`);
    await writeFile(path, bytes, { mode: 0o600 });
    const stdout = await new Promise((resolve, reject) => {
      const child = execFile('python3', [fileURLToPath(new URL('./invoice-extract.py', import.meta.url)), path], {
        timeout: 60_000, maxBuffer: 4 * 1024 * 1024, detached: true, killSignal: 'SIGKILL',
        env: { ...process.env, OMP_THREAD_LIMIT: '1', PYTHONDONTWRITEBYTECODE: '1' },
      }, (error, output) => {
        // Kill any OCR/PDF descendants before the temporary directory is removed.
        if (error && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
        if (error) reject(failure(error.killed ? 504 : error.code === 'ENOENT' ? 503 : 422,
          error.killed ? 'Распознавание заняло слишком много времени.' : error.code === 'ENOENT' ? 'Локальное распознавание недоступно.' : 'Не удалось прочитать файл. Проверьте формат или загрузите другой файл.'));
        else resolve(output);
      });
    });
    let result;
    try { result = JSON.parse(stdout); } catch { throw failure(422, 'Не удалось прочитать результат распознавания.'); }
    if (result.error) throw failure(result.status || 422, result.error);
    if (typeof result.text !== 'string' || !Array.isArray(result.rows) || !Array.isArray(result.warnings)) {
      throw failure(422, 'Некорректный результат распознавания.');
    }
    return { text: result.text, rows: result.rows.slice(0, 400), warnings: result.warnings };
  } finally {
    try { if (directory) await rm(directory, { recursive: true, force: true }); }
    finally { running = false; }
  }
}
