import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractInvoice } from './invoice-extract.mjs';

const csvFile = (content) => ({ name: 'накладная.csv', base64: Buffer.from(content).toString('base64') });

test('CSV preserves barcode and parses decimal comma with named columns', async () => {
  const result = await extractInvoice(csvFile('Наименование;Штрихкод;Количество;Цена\nЧай;0012345678901;3;12,50\nИтого;;;37,50'));
  assert.deepEqual(result.rows, [{ name: 'Чай', barcode: '0012345678901', quantity: 3, price: 12.5 }]);
  assert.match(result.warnings[0], /черновик/);
});

test('ambiguous quantities are not guessed', async () => {
  const result = await extractInvoice(csvFile('Товар;Кол-во;Цена\nСтакан;4/216;15'));
  assert.deepEqual(result.rows, [{ name: 'Стакан', price: 15 }]);
  assert.ok(result.warnings.some(w => w.includes('Неоднозначные')));
});

test('unstructured CSV returns original text for review, no inferred goods', async () => {
  const result = await extractInvoice(csvFile('Произвольный текст без таблицы'));
  assert.equal(result.rows.length, 0);
  assert.match(result.text, /Произвольный/);
});

test('row cap and concurrent request rejection', async () => {
  const task = extractInvoice(csvFile('Товар;Количество;Цена\n' + Array.from({ length: 410 }, (_, i) => `Товар ${i};1;20`).join('\n')));
  await assert.rejects(extractInvoice(csvFile('a;b')), { status: 429 });
  const result = await task;
  assert.equal(result.rows.length, 400);
  assert.ok(result.warnings.some(w => w.includes('400')));
});

test('validation rejects unsupported, oversized and invalid base64 input', async () => {
  await assert.rejects(extractInvoice({ name: 'file.exe', base64: 'YQ==' }), { status: 415 });
  await assert.rejects(extractInvoice({ name: 'file.csv', base64: '!invalid!' }), { status: 400 });
  await assert.rejects(extractInvoice({ name: 'file.csv', base64: 'A'.repeat(14 * 1024 * 1024) }), { status: 413 });
  await assert.rejects(extractInvoice({ name: 'file.png', base64: 'YQ==' }), { status: 422 });
  assert.equal((await extractInvoice(csvFile('Товар;Цена\nЧай;12'))).rows.length, 1);
});

test('text parser supports OCR spacing with matching total; slash is never arithmetic', () => {
  const script = fileURLToPath(new URL('./invoice-extract.py', import.meta.url));
  const source = [
    'Чай  2  12,50  25,00',
    'Стакан  4/216  10  40',
    'Ошибка  2  10  99',
    'Мыло хозяйственное 3 10,50 31,50',
    'Стакан 4/216 10 40',
    'Итого 3 10 30',
    'Итого 4/216 10 40',
    '12345 4/216 10 40',
    '1 | Чековая лента 8045 "4     шт   4/72    80,00   24480',
  ].join('\n');
  const code = `import importlib.util,json\ns=importlib.util.spec_from_file_location('invoice',${JSON.stringify(script)})\nm=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nprint(json.dumps(m.text_rows(${JSON.stringify(source)})))\n`;
  const result = JSON.parse(execFileSync('python3', ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }));
  assert.deepEqual(result, [
    { name: 'Чай', quantity: 2, price: 12.5 },
    { name: 'Стакан', price: 10 },
    { name: 'Мыло хозяйственное', quantity: 3, price: 10.5 },
    { name: 'Стакан', price: 10 },
    { name: 'Чековая лента 8045 "4', price: 80 },
  ]);
});
