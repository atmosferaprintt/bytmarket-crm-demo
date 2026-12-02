"""Local invoice extraction; output is an untrusted draft, never a ledger operation."""
import csv
import io
import json
import math
import os
from pathlib import Path
import re
import resource
import subprocess
import sys
import time
import zipfile

MAX_ROWS = 400
MAX_TEXT = 150_000
DEADLINE = time.monotonic() + 50
WARNINGS = ['Распознанные данные - черновик. Проверьте товары, количество и цены по оригиналу.']


def number(value):
    s = str(value).strip().replace('\u00a0', ' ')
    if not re.fullmatch(r'[+-]?(?:\d+|\d{1,3}(?: \d{3})+)(?:[.,]\d+)?', s):
        return None
    result = float(s.replace(' ', '').replace(',', '.'))
    return result if math.isfinite(result) and 0 <= result <= 1e12 else None


def header(value):
    return re.sub(r'[^а-яa-z0-9]', '', str(value).lower().replace('ё', 'е'))


HEADERS = {
    'name': {'наименование', 'наименованиетовара', 'товар', 'номенклатура', 'название', 'product', 'name', 'description'},
    'barcode': {'штрихкод', 'barcode', 'ean', 'ean13'},
    'quantity': {'количество', 'колво', 'кол', 'qty', 'quantity'},
    'price': {'цена', 'ценазашт', 'ценазаед', 'price', 'unitprice'},
}


def table_rows(table):
    rows, mapping = [], {}
    for values in table:
        proposed = {field: i for i, value in enumerate(values) for field, names in HEADERS.items() if header(value) in names}
        if 'name' in proposed and ('quantity' in proposed or 'price' in proposed):
            mapping = proposed
            continue
        if not mapping:
            continue
        cell = lambda field: str(values[mapping[field]]).strip() if field in mapping and mapping[field] < len(values) and values[mapping[field]] is not None else ''
        name = cell('name')
        if not name or re.match(r'^(итого|всего|total)(\b|:)', name, re.I):
            continue
        row = {'name': name[:500]}
        for field in ('quantity', 'price'):
            raw = cell(field)
            parsed = number(raw)
            if parsed is not None:
                row[field] = parsed
            elif raw:
                WARNINGS.append('Неоднозначные числовые значения оставлены пустыми: проверьте оригинал.')
        barcode = cell('barcode')
        if re.fullmatch(r'\d{8,14}', barcode):
            row['barcode'] = barcode
        if 'quantity' in row or 'price' in row:
            rows.append(row)
    return rows


def text_rows(text):
    table = [re.split(r'\s{2,}|\t', line.strip()) for line in text.splitlines() if line.strip()]
    rows = table_rows(table)
    if rows:
        return rows
    for cells in table:
        # Without headers require separate quantity, price, total and matching arithmetic.
        if len(cells) < 4:
            # OCR can collapse column gaps. Accept only three unambiguous trailing
            # numbers with matching arithmetic; never split values such as 4/216.
            token = r'\d+(?:[.,]\d+)?'
            quantity_token = r'(?:' + token + r'|\d+/\d+)'
            match = re.fullmatch(r'(.+?)\s+(' + quantity_token + r')\s+(' + token + r')\s+(' + token + r')', ' '.join(cells))
            if not match:
                continue
            cells = list(match.groups())
        qty, price, total = [number(v) for v in cells[-3:]]
        name = ' '.join(cells[:-3]).strip()
        name = re.sub(r'^\d+\s*[|.)]\s*', '', name)
        name = re.sub(r'\s+(?:шт\.?|кг|л|м|упак\.?)$', '', name, flags=re.I).strip()
        if not name or not re.search(r'[a-zа-я]', name, re.I) or re.match(r'^(итого|всего|total)\b', name, re.I):
            continue
        if re.fullmatch(r'\d+/\d+', cells[-3].strip()) and price is not None and total is not None:
            rows.append({'name': name[:500], 'price': price})
            WARNINGS.append('В отдельных строках количество неоднозначно (например, 4/72). Оно оставлено пустым: проверьте количество по оригиналу.')
            continue
        if None not in (qty, price, total) and qty > 0 and abs(qty * price - total) <= 0.02:
            rows.append({'name': name[:500], 'quantity': qty, 'price': price})
    return rows


def run(args):
    remaining = DEADLINE - time.monotonic()
    if remaining <= 0:
        raise subprocess.TimeoutExpired(args, 50)
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=remaining, check=True)
    return result.stdout.decode('utf-8', errors='replace')[:MAX_TEXT]


def ocr(path):
    return run(['tesseract', str(path), 'stdout', '-l', 'rus+eng', '--psm', '6', '-c', 'preserve_interword_spaces=1'])


def extract(path):
    suffix = path.suffix.lower()
    rows = []
    if suffix == '.csv':
        raw = path.read_bytes()
        try:
            text = raw.decode('utf-8-sig')
        except UnicodeDecodeError:
            text = raw.decode('cp1251')
        try:
            dialect = csv.Sniffer().sniff(text[:8192], delimiters=';,\t')
        except csv.Error:
            dialect = csv.excel
        table = []
        for i, row in enumerate(csv.reader(io.StringIO(text), dialect)):
            if i >= 5000:
                WARNINGS.append('Прочитаны только первые 5000 строк таблицы.')
                break
            table.append(row[:100])
        rows = table_rows(table)
    elif suffix in ('.xlsx', '.xls'):
        table, texts = [], []
        if suffix == '.xlsx':
            import openpyxl
            with zipfile.ZipFile(path) as archive:
                entries = archive.infolist()
                if len(entries) > 1000 or sum(e.file_size for e in entries) > 100 * 1024 * 1024:
                    raise ValueError('Слишком большой распакованный документ.')
            book = openpyxl.load_workbook(path, read_only=True, data_only=True, keep_links=False)
            sheets = (sheet.iter_rows(max_row=5000, max_col=min(sheet.max_column or 100, 100), values_only=True) for sheet in book.worksheets[:10])
        else:
            import xlrd
            book = xlrd.open_workbook(str(path), on_demand=True)
            sheets = ([sheet.row_values(i, 0, min(sheet.ncols, 100)) for i in range(min(sheet.nrows, 5000))] for sheet in [book.sheet_by_index(i) for i in range(min(book.nsheets, 10))])
        for sheet in sheets:
            table = list(sheet)
            texts.extend('\t'.join('' if v is None else str(v) for v in row) for row in table)
            rows.extend(table_rows(table))
        text = '\n'.join(texts)
        if suffix == '.xlsx':
            book.close()
        else:
            book.release_resources()
        WARNINGS.append('В таблицах проверяются до 10 листов, 5000 строк и 100 колонок на лист. Формулы без сохранённых значений могут быть пустыми.')
    elif suffix == '.pdf':
        if not path.read_bytes().startswith(b'%PDF-'):
            raise ValueError('Неверный формат PDF.')
        WARNINGS.append('Обработаны только первые 10 страниц PDF.')
        text = run(['pdftotext', '-f', '1', '-l', '10', '-layout', str(path), '-'])
        if len(re.sub(r'\W', '', text)) >= 30:
            WARNINGS.append('Использован текстовый слой PDF. Если документ содержит также страницы-сканы, их данные могут отсутствовать: проверьте оригинал.')
        if len(re.sub(r'\W', '', text)) < 30:
            run(['pdftoppm', '-f', '1', '-l', '10', '-scale-to', '2200', '-png', str(path), str(path.parent / 'page')])
            parts = []
            for page in sorted(path.parent.glob('page-*.png')):
                try:
                    parts.append(ocr(page))
                except subprocess.TimeoutExpired:
                    WARNINGS.append('Достигнут лимит времени. Распознана только часть страниц.')
                    break
            text = '\n'.join(parts)
        rows = text_rows(text)
    else:
        data = path.read_bytes()[:8]
        if not (data.startswith(b'\xff\xd8\xff') or data == b'\x89PNG\r\n\x1a\n'):
            raise ValueError('Неверный формат изображения.')
        text = ocr(path)
        rows = text_rows(text)
    if len(rows) > MAX_ROWS:
        WARNINGS.append('Показаны только первые 400 товарных строк.')
    if len(text) > MAX_TEXT:
        WARNINGS.append('Текст обрезан до 150000 символов.')
    if not rows:
        WARNINGS.append('Не удалось уверенно выделить товары. Используйте распознанный текст и оригинал для ручного ввода.')
    return {'text': text[:MAX_TEXT], 'rows': rows[:MAX_ROWS], 'warnings': list(dict.fromkeys(WARNINGS))}


if __name__ == '__main__':
    # Also inherited by native OCR/PDF subprocesses; prevent unbounded memory and output files.
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 * 1024, 768 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (55, 55))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 * 1024 * 1024, 32 * 1024 * 1024))
    try:
        print(json.dumps(extract(Path(sys.argv[1])), ensure_ascii=False))
    except (ImportError, FileNotFoundError):
        print(json.dumps({'error': 'Локальные компоненты распознавания недоступны.', 'status': 503}))
    except subprocess.TimeoutExpired:
        print(json.dumps({'error': 'Распознавание заняло слишком много времени.', 'status': 504}))
    except Exception:
        print(json.dumps({'error': 'Не удалось прочитать файл. Проверьте формат и целостность документа.', 'status': 422}))
