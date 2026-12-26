/**
 * CSV 领域逻辑（纯函数，零框架依赖）
 *
 * CSV 格式规格（与原版完全一致，保证老数据可无缝迁移）：
 * - UTF-8 带 BOM（\uFEFF），保证 Excel 直接打开不乱码
 * - \r\n 行尾
 * - 除 amount/createdAt/updatedAt 外所有字段一律加双引号，内部 " 转义为 ""
 * - 列序固定：id,amount,category,subcategory,date,note,createdAt,updatedAt
 */
(function (global) {
  'use strict';

  const HEADERS = ['id', 'amount', 'category', 'subcategory', 'date', 'note', 'createdAt', 'updatedAt'];
  const NUMERIC_INDEXES = new Set([1, 6, 7]); // amount, createdAt, updatedAt
  const BOM = '\uFEFF';

  function buildCSVContent(expenses) {
    function quote(value) {
      return '"' + String(value ?? '').replace(/"/g, '""') + '"';
    }
    const lines = [HEADERS.map((k, i) => NUMERIC_INDEXES.has(i) ? k : quote(k)).join(',')];
    for (const e of expenses) {
      lines.push([quote(e.id), e.amount, quote(e.category), quote(e.subcategory), quote(e.date),
        quote(e.note), e.createdAt, e.updatedAt].join(','));
    }
    return BOM + lines.join('\r\n');
  }

  // 按逻辑行分隔，保留引号内部的原始换行。坏行不尝试修补。
  function* csvRows(text) {
    let fields = [], cell = '', quoted = false, closed = false, invalid = false;
    for (let i = 0; i <= text.length; i++) {
      const ch = text[i];
      if (quoted && ch !== undefined) {
        if (ch !== '"') cell += ch;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (ch === ',' || ch === '\r' || ch === '\n' || ch === undefined) {
        fields.push(cell);
        cell = '';
        if (ch !== ',') {
          if (fields.length > 1 || fields[0].trim() || quoted || closed || invalid) {
            yield invalid || quoted ? [] : fields;
          }
          if (ch === '\r' && text[i + 1] === '\n') i++;
          fields = [];
          invalid = false;
        }
        closed = false;
      } else if (ch === '"' && !cell && !closed) quoted = true;
      else if (ch === '"' || closed) invalid = true;
      else cell += ch;
    }
  }

  function parseCSVLine(line) {
    return csvRows(line).next().value || [''];
  }

  function validDate(date) {
    if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false;
    const d = new Date(date + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date;
  }

  function validAmount(value) {
    const text = String(value).trim();
    const n = Number(text);
    return /^(?:\d+\.?\d{0,2}|\.\d{1,2})$/.test(text) && n > 0 &&
      Number.isSafeInteger(Math.round(n * 100)) && Math.round(n * 100) / 100 === n &&
      (n < 1e12 || n.toFixed(2) === Number(text.split('.')[0] || 0) + '.' + (text.split('.')[1] || '').padEnd(2, '0'));
  }

  function parseCSV(text, existingIds = new Set()) {
    const stats = { total: 0, duplicateCount: 0, invalidCount: 0, successCount: 0 };
    const records = [], seen = new Set(existingIds);
    const now = Date.now();
    const rows = csvRows(String(text ?? '').replace(/^\uFEFF/, ''));
    const header = rows.next().value;
    if (!header || header.length < 6 || header.length > HEADERS.length ||
        !header.every((name, i) => name.trim() === HEADERS[i])) {
      return { records, stats, invalidHeader: true };
    }
    for (const fields of rows) {
      stats.total++;
      const [id, amount, category, subcategory, date, note, createdAt, updatedAt] = fields;
      if (fields.length < 6 || fields.length > 8 || !category.trim() ||
          !validAmount(amount) || !validDate(date) ||
          [createdAt, updatedAt].some(v => v && (!/^\d+$/.test(v) || !Number.isSafeInteger(+v)))) {
        stats.invalidCount++;
        continue;
      }
      if (id && seen.has(id)) {
        stats.duplicateCount++;
        continue;
      }
      const key = id || generateId();
      seen.add(key);
      records.push({
        id: key, amount: Number(amount), category, subcategory, date, note,
        createdAt: createdAt ? Number(createdAt) : now, updatedAt: updatedAt ? Number(updatedAt) : now
      });
    }
    stats.successCount = records.length;
    return { records, stats };
  }

  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substring(2);
  }

  global.WalletCSV = { HEADERS, buildCSVContent, parseCSVLine, parseCSV, validDate, validAmount };
})(window);
