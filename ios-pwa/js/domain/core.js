/* Pure domain functions. Amounts are integer cents; calendar arithmetic uses UTC. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WalletCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const CATEGORIES = [
    { name: "餐饮", icon: "food", color: "#f09945" },
    { name: "交通", icon: "bus", color: "#5596ed" },
    { name: "购物", icon: "bag", color: "#dc7ba6" },
    { name: "居住", icon: "home", color: "#9b85d7" },
    { name: "娱乐", icon: "game", color: "#51b7a1" },
    { name: "医疗", icon: "heart", color: "#e97a7b" },
    { name: "AI", icon: "ai", color: "#6878d8" },
    { name: "其他", icon: "grid", color: "#8b97a7" },
  ];
  const categoryNames = new Set(CATEGORIES.map(c => c.name));
  const SUBS = {
    餐饮: ["早餐", "午餐", "晚餐", "零食", "饮料"],
    交通: ["打车", "公交", "地铁", "加油", "保险", "停车"],
    购物: ["日用品", "网购", "服饰", "数码"],
    居住: ["房租", "水电", "物业", "装修"],
    娱乐: ["电影", "游戏", "旅游", "运动"],
    医疗: ["门诊", "买药", "体检"],
    AI: ["订阅", "API 用量", "其他"],
    其他: ["礼品", "捐赠", "其它"],
  };
  // Separate chart colours from the eight main-category icon colours.
  const CHART_COLORS = [
    "#4c78a8", "#f28e2b", "#8c6bb1", "#2ca58d", "#de6b91", "#a3a948",
    "#c66152", "#45a2c1", "#b97947", "#6c79cc", "#bf5f9f", "#5c9b57",
    "#e0ab39", "#527e8c", "#a86b72", "#4f9aa0", "#cf744a", "#667a46",
    "#aa78bd", "#3b8ac4", "#b48a38", "#798fbd", "#c25268", "#92959d",
  ];
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const colorDistance = (a, b) => Math.sqrt(
    2 * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + 3 * (a[2] - b[2]) ** 2,
  );
  function extraChartColor(index) {
    // Golden-angle hue stepping extends the palette instead of cycling it.
    const h = (index * 137.508 + 25) % 360 / 60;
    const s = [0.64, 0.78, 0.55][index % 3], l = [0.48, 0.59, 0.42][Math.floor(index / 3) % 3];
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(h % 2 - 1)), m = l - c / 2;
    const channels = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x]
      : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
    return "#" + channels.map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("");
  }
  // Very large imports can contain thousands of different subcategories.
  // The rounded HSL generator has finitely many colours. Beyond the normal
  // palette use disjoint blue, orange and green RGB ranges in linear time.
  function largePalette(count) {
    const bases = [0x2145b4, 0xb85020, 0x23961f];
    return Array.from({ length: count }, (_, i) => {
      const band = i === count - 1 && i % 3 === 0 ? 1 : i % 3;
      // Permute 18 bits, six per channel, without neighbouring repeats.
      const variant = (Math.floor(i / 3) * 81157) & 0x3ffff;
      const color = bases[band] + ((variant >> 12) << 16) +
        (((variant >> 6) & 63) << 8) + (variant & 63);
      return "#" + color.toString(16).padStart(6, "0");
    });
  }
  let palette = [];
  function chartColors(count) {
    if (count > 128) return largePalette(count);
    if (count === palette.length) return palette;
    const colors = new Set(CHART_COLORS);
    // Keep spare candidates so a long chart does not end with similar leftovers.
    for (let i = 0; colors.size < count * 2; i++) colors.add(extraChartColor(i));
    const available = [...colors].map((color) => ({ color, rgb: rgb(color), distance: Infinity }));
    const result = [];
    let first, previous;
    for (let i = 0; i < count; i++) {
      let best = 0, bestScore = -1;
      if (previous) available.forEach((candidate, j) => {
        let adjacent = colorDistance(candidate.rgb, previous);
        candidate.distance = Math.min(candidate.distance, adjacent);
        // The last and first pie sectors are neighbours too.
        if (i === count - 1) adjacent = Math.min(adjacent, colorDistance(candidate.rgb, first));
        const score = candidate.distance * 0.6 + adjacent * 0.4;
        if (score > bestScore) { best = j; bestScore = score; }
      });
      const chosen = available.splice(best, 1)[0];
      first ||= chosen.rgb;
      previous = chosen.rgb;
      result.push(chosen.color);
    }
    palette = result;
    return result;
  }
  const HEADERS = [
    "id",
    "amount",
    "category",
    "subcategory",
    "date",
    "note",
    "createdAt",
    "updatedAt",
  ];
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const pad = (v) => String(v).padStart(2, "0");
  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  const monthLengths = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function validDate(s) {
    if (
      typeof s !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
      s < "1900-01-01" ||
      s > "2199-12-31"
    )
      return false;
    const month = Number(s.slice(5, 7)), day = Number(s.slice(8));
    if (month === 2 && day === 29) {
      const year = Number(s.slice(0, 4));
      return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    }
    return day > 0 && day <= monthLengths[month];
  }
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (s, n) =>
    iso(new Date(Date.parse(s + "T00:00:00Z") + n * 86400000));
  function shiftMonth(s, n) {
    const d = new Date(s.slice(0, 7) + "-01T00:00:00Z");
    d.setUTCMonth(d.getUTCMonth() + n);
    return iso(d);
  }
  function monday(s) {
    const day = new Date(s + "T00:00:00Z").getUTCDay();
    return addDays(s, -(day || 7) + 1);
  }
  function weekKey(s) {
    // ISO weeks belong to their Thursday's year. Its first Thursday is in W01.
    const d = new Date(s + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
    const year = d.getUTCFullYear();
    return `${year}-W${pad(1 + Math.floor((d.getTime() - Date.UTC(year, 0, 1)) / 604800000))}`;
  }
  function weekStart(key) {
    return addDays(
      monday(key.slice(0, 4) + "-01-04"),
      (Number(key.slice(6)) - 1) * 7,
    );
  }
  function keyFor(type, date) {
    return type === "week"
      ? weekKey(date)
      : type === "year"
        ? date.slice(0, 4)
        : date.slice(0, 7);
  }
  function range(type, key, now = today()) {
    key = key || keyFor(type, now);
    if (type === "all") return { start: "1900-01-01", end: "2199-12-31" };
    if (type === "week") {
      const start = weekStart(key);
      return { start, end: addDays(start, 6) };
    }
    if (type === "year") return { start: key + "-01-01", end: key + "-12-31" };
    const start = key + "-01";
    return { start, end: addDays(shiftMonth(start, 1), -1) };
  }
  function previous(type, key) {
    if (type === "all") return null;
    const r = range(type, key);
    return range(type, keyFor(type, addDays(r.start, -1)));
  }
  // Like-for-like comparison: an in-progress period is compared with the same
  // weekday, day of month or month/day of the previous period; finished periods compare in full.
  function sameSpan(type, key, now = today()) {
    if (!["week", "month", "year"].includes(type)) return null;
    const current = range(type, key, now), before = previous(type, key);
    if (!(current.start <= now && now <= current.end))
      return { current, previous: before, partial: false };
    let end;
    if (type === "year") {
      end = before.start.slice(0, 4) + now.slice(4);
      if (!validDate(end)) end = before.start.slice(0, 4) + "-02-28";
    } else {
      end = addDays(before.start, Math.round((Date.parse(now) - Date.parse(current.start)) / 86400000));
      if (end > before.end) end = before.end;
    }
    return { current: { start: current.start, end: now }, previous: { start: before.start, end }, partial: true };
  }
  function spanLabel(r, year = "") {
    const day = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
    const head = (r.start.slice(0, 4) === year ? "" : r.start.slice(0, 4) + "/") + day(r.start);
    if (r.start === r.end) return head;
    return `${head}–${r.end.slice(0, 4) === r.start.slice(0, 4) ? "" : r.end.slice(0, 4) + "/"}${day(r.end)}`;
  }
  function adjacentPeriod(type, key, direction) {
    if (!["week", "month", "year"].includes(type) || ![-1, 1].includes(direction)) return null;
    if (typeof key !== "string" || !({ week: /^\d{4}-W\d{2}$/, month: /^\d{4}-\d{2}$/, year: /^\d{4}$/ })[type].test(key)) return null;
    try {
      const current = range(type, key);
      if (keyFor(type, current.start) !== key || current.end < "1900-01-01" || current.start > "2199-12-31") return null;
      const date = type === "week" ? addDays(current.start, direction * 7)
        : shiftMonth(current.start, direction * (type === "year" ? 12 : 1));
      const nextKey = keyFor(type, date), next = range(type, nextKey);
      return next.end < "1900-01-01" || next.start > "2199-12-31" ? null : nextKey;
    } catch { return null; }
  }
  function periodLabel(type, key) {
    if (type === "year") return `${key}年`;
    if (type === "month")
      return `${key.slice(0, 4)}年${Number(key.slice(5))}月`;
    const start = weekStart(key),
      end = addDays(start, 6);
    return `${start.slice(0, 4)} · ${Number(start.slice(5, 7))}/${Number(start.slice(8))}–${Number(end.slice(5, 7))}/${Number(end.slice(8))}`;
  }
  function periods(records, type, now = today()) {
    const keys = new Set([keyFor(type, now)]);
    if (type === "week") {
      const dates = new Set();
      for (const e of records) dates.add(e.date);
      for (const date of dates) keys.add(weekKey(date));
    } else {
      for (const e of records) keys.add(keyFor(type, e.date));
    }
    return [...keys].sort().reverse();
  }
  function cents(value, allowZero = false) {
    const s = String(value).trim();
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(s))
      throw new Error("请输入有效金额，最多两位小数");
    const [a, b = ""] = s.split("."),
      n = Number(a) * 100 + Number(b.padEnd(2, "0"));
    if (!Number.isSafeInteger(n) || (!allowZero && n <= 0))
      throw new Error("金额需要大于 0");
    return n;
  }
  const currency = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  function money(value) {
    // At large totals a floating-point yuan amount cannot represent each cent.
    if (Math.abs(value) >= 2 ** 52 && Number.isSafeInteger(value)) {
      const whole = Math.trunc(value / 100);
      return currency.format(whole).slice(0, -2) + pad(Math.abs(value % 100));
    }
    return currency.format(value / 100);
  }
  function newId() {
    return typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
  function textField(value, max, label) {
    if (typeof value !== "string" || value.length > max)
      throw new Error(`${label}格式不正确`);
    return value;
  }
  const validStamp = v => Number.isSafeInteger(v) && v > 0 && v <= 8640000000000000;
  function normalizeRecord(raw, legacy = false) {
    if (!raw || typeof raw !== "object") throw new Error("记录格式不正确");
    const amountCents = legacy ? cents(raw.amount) : raw.amountCents;
    if (
      !Number.isSafeInteger(amountCents) ||
      amountCents <= 0 ||
      amountCents > 99999999999
    )
      throw new Error("金额超出范围");
    if (!validDate(raw.date))
      throw new Error("日期无效，请使用 1900–2199 年的真实日期");
    const category = textField(raw.category, 40, "分类");
    if (!categoryNames.has(category))
      throw new Error(`不支持的分类：${category}`);
    const createdAt = Number(raw.createdAt), updatedAt = Number(raw.updatedAt);
    const createdValid = validStamp(createdAt), updatedValid = validStamp(updatedAt);
    const fallback = createdValid && updatedValid ? 0 : Date.now();
    const id = raw.id ? textField(raw.id, 160, "记录 ID") : newId();
    const subcategory = textField(raw.subcategory ?? "", 40, "子分类");
    if (subcategory && !subcategory.trim()) throw new Error("子分类数据无效");
    return {
      id,
      amountCents,
      category,
      subcategory,
      date: raw.date,
      note: textField(raw.note ?? "", 2000, "备注"),
      createdAt: createdValid ? createdAt : fallback,
      updatedAt: updatedValid ? updatedAt : fallback,
    };
  }
  function initialState() {
    return {
      version: 1,
      revision: 0,
      expenses: [],
      subcategories: clone(SUBS),
      budgetCents: 0,
    };
  }
  function validateState(raw) {
    if (!raw || raw.version !== 1 || !Array.isArray(raw.expenses))
      throw new Error("不支持的备份或数据版本");
    if (
      !Number.isSafeInteger(raw.budgetCents) ||
      raw.budgetCents < 0 ||
      raw.budgetCents > 99999999999
    )
      throw new Error("预算数据无效");
    const state = {
      version: 1,
      revision: Number.isSafeInteger(raw.revision) ? raw.revision : 0,
      expenses: [],
      subcategories: {},
      budgetCents: raw.budgetCents,
    };
    const ids = new Set(), known = {};
    for (const c of CATEGORIES) {
      // Pre-1.3 snapshots and recovery points have seven categories. Add only
      // the missing new category; preserve explicit lists, including [] and errors.
      const subs = c.name === "AI" && raw.subcategories &&
        !Object.prototype.hasOwnProperty.call(raw.subcategories, c.name)
        ? SUBS.AI : raw.subcategories && raw.subcategories[c.name];
      if (!Array.isArray(subs)) throw new Error("子分类数据无效");
      const names = known[c.name] = new Set();
      for (const s of subs) {
        if (typeof s !== "string" || !s.trim() || s.length > 40 || names.has(s))
          throw new Error("子分类数据无效");
        names.add(s);
      }
      state.subcategories[c.name] = [...names];
    }
    let total = 0;
    for (const e of raw.expenses) {
      if (!e || typeof e.id !== "string" || !e.id || !validStamp(e.createdAt) || !validStamp(e.updatedAt))
        throw new Error("账目 ID 或时间戳无效");
      const row = normalizeRecord(e);
      if (ids.has(row.id)) throw new Error("备份中存在重复记录 ID");
      ids.add(row.id);
      state.expenses.push(row);
      total += row.amountCents;
      registerSub(state, known, row);
    }
    verifyTotal(total);
    return state;
  }
  function registerSub(state, known, { category, subcategory }) {
    if (subcategory && !known[category].has(subcategory)) {
      known[category].add(subcategory);
      state.subcategories[category].push(subcategory);
    }
  }
  function reconcileSubs(state) {
    const known = {};
    for (const c of CATEGORIES) known[c.name] = new Set(state.subcategories[c.name]);
    for (const e of state.expenses) registerSub(state, known, e);
  }
  const within = (records, r) =>
    r ? records.filter((e) => e.date >= r.start && e.date <= r.end) : [];
  function verifyTotal(n) {
    if (!Number.isSafeInteger(n)) throw new Error("账目总额超出精确计算范围");
    return n;
  }
  function sum(records) {
    return verifyTotal(records.reduce((v, e) => v + e.amountCents, 0));
  }
  function breakdown(records, category = "") {
    const map = new Map();
    for (const e of records) {
      if (category && e.category !== category) continue;
      const name = category ? e.subcategory || "未分类" : e.category;
      map.set(name, (map.get(name) || 0) + e.amountCents);
    }
    const groups = [...map].map(([name, value]) => ({ name, value: verifyTotal(value) }))
      .sort((a, b) => b.value - a.value || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const colors = category ? chartColors(groups.length) : [];
    return groups.map((g, i) => ({ ...g, color: category ? colors[i]
      : (CATEGORIES.find((c) => c.name === g.name) || {}).color }));
  }
  function buckets(records, type, key, granularity = "month", category = "") {
    let start, end, step, label;
    if (type === "all") {
      start = end = records[0]?.date || today();
      for (const e of records) {
        if (e.date < start) start = e.date;
        if (e.date > end) end = e.date;
      }
      if (granularity === "year") {
        start = start.slice(0, 4) + "-01-01";
        step = (s) => shiftMonth(s, 12);
        label = (s) => s.slice(0, 4);
      } else {
        start = start.slice(0, 7) + "-01";
        step = (s) => shiftMonth(s, 1);
        label = (s) => s.slice(0, 7);
      }
    } else {
      ({ start, end } = range(type, key));
      step = type === "year" ? (s) => shiftMonth(s, 1) : (s) => addDays(s, 1);
      label =
        type === "year"
          ? (s) => Number(s.slice(5, 7)) + "月"
          : (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
    }
    const rows = [], index = new Map();
    const keyLength = type === "all" && granularity === "year" ? 4
      : type === "year" || type === "all" ? 7 : 10;
    for (let s = start; s <= end;) {
      const next = step(s), bucket = {
        start: s,
        end: addDays(next, -1),
        label: label(s),
        value: 0,
        parts: {},
      };
      rows.push(bucket);
      index.set(s.slice(0, keyLength), bucket);
      s = next;
    }
    for (const e of records) {
      const bucket = index.get(e.date.slice(0, keyLength));
      if (!bucket) continue;
      const part = category ? e.subcategory || "未分类" : e.category;
      bucket.value += e.amountCents;
      // User-defined names may collide with Object.prototype, e.g. "__proto__".
      if (Object.prototype.hasOwnProperty.call(bucket.parts, part)) bucket.parts[part] += e.amountCents;
      else Object.defineProperty(bucket.parts, part, {
        value: e.amountCents, writable: true, enumerable: true, configurable: true,
      });
    }
    for (const bucket of rows) verifyTotal(bucket.value);
    return rows;
  }
  function trend(records, type, now = today()) {
    const count = type === "week" ? 8 : type === "month" ? 12 : 5,
      list = [];
    for (let i = count - 1; i >= 0; i--) {
      const date =
        type === "week"
          ? addDays(now, -i * 7)
          : shiftMonth(now, -i * (type === "year" ? 12 : 1));
      const key = keyFor(type, date),
        r = range(type, key);
      list.push({
        label:
          type === "week"
            ? `${Number(r.start.slice(5, 7))}/${Number(r.start.slice(8))}`
            : type === "month"
              ? key.slice(2).replace("-", "/")
              : key,
        value: 0,
        start: r.start,
        end: r.end,
      });
    }
    // Periods are contiguous. Only one bucket can contain a given expense.
    for (const e of records) {
      if (e.date < list[0].start || e.date > list[count - 1].end) continue;
      let lo = 0, hi = count - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (list[mid].end < e.date) lo = mid + 1;
        else hi = mid;
      }
      list[lo].value += e.amountCents;
    }
    for (const item of list) verifyTotal(item.value);
    return list;
  }
  // Parse records across line boundaries, including quoted embedded CR/LF.
  function eachCSVRow(text, visit) {
    text = String(text);
    let i = text[0] === "\uFEFF" ? 1 : 0, row = [];
    while (i <= text.length) {
      if (text[i] === '"') {
        let cell = "";
        while (true) {
          const start = ++i;
          i = text.indexOf('"', start);
          if (i < 0) throw new Error("CSV 存在未闭合的引号");
          cell += text.slice(start, i++);
          if (text[i] !== '"') break;
          cell += '"';
        }
        row.push(cell);
        if (i < text.length && !",\r\n".includes(text[i]))
          throw new Error("CSV 引号后出现多余内容");
      } else {
        const start = i;
        while (i < text.length && !",\r\n".includes(text[i])) {
          if (text[i] === '"') throw new Error("CSV 引号格式不正确");
          i++;
        }
        row.push(text.slice(start, i));
      }
      const separator = text[i++];
      if (separator === ",") continue;
      if (separator === "\r" && text[i] === "\n") i++;
      if (row.some((s) => s.trim())) visit(row);
      row = [];
    }
  }
  function csvRows(text) {
    const rows = [];
    eachCSVRow(text, row => rows.push(row));
    return rows;
  }
  // Legacy exports can omit timestamps. Never assign import time to an
  // unknown update: it would make an old file look newer than the ledger.
  function csvTimestamp(value) {
    const s = value.trim();
    if (!s) return null;
    const n = /^\d+$/.test(s) ? Number(s)
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(s) &&
        validDate(s.slice(0, 10)) ? Date.parse(s) : NaN;
    if (!validStamp(n)) throw new Error("账目时间戳无效");
    return n;
  }
  function parseCSV(text) {
    const headerError = "CSV 表头不匹配，请导入 Wallet 导出的文件";
    const records = [],
      errors = [],
      seen = new Set();
    let duplicateCount = 0, rowNumber = 0;
    eachCSVRow(text, values => {
      if (++rowNumber === 1) {
        if (values.length !== HEADERS.length || HEADERS.some((h, i) => values[i] !== h))
          throw new Error(headerError);
        return;
      }
      try {
        if (values.length !== HEADERS.length) throw new Error("列数不正确");
        const [id, amount, category, subcategory, date, note, created, updated] = values;
        const updatedAt = csvTimestamp(updated) ?? 1;
        const createdAt = csvTimestamp(created) ?? updatedAt;
        const e = normalizeRecord({ id, amount, category, subcategory, date, note, createdAt, updatedAt }, true);
        if (seen.has(e.id)) {
          duplicateCount++;
          return;
        }
        seen.add(e.id);
        records.push(e);
      } catch (e) {
        errors.push({ row: rowNumber, message: e.message });
      }
    });
    if (!rowNumber) throw new Error(headerError);
    return { records, errors, duplicateCount, total: rowNumber - 1 };
  }
  function escapeCSV(value) {
    const text = String(value);
    return text.includes('"') ? text.replaceAll('"', '""') : text;
  }
  function toCSV(records) {
    const header = HEADERS.map((v, i) => [1, 6, 7].includes(i) ? v : '"' + v + '"').join(",");
    // Flush chunks to keep the intermediate field array bounded on big exports.
    const chunks = ["\uFEFF", header], fields = [];
    let i = 0;
    for (const e of records) {
      fields[i++] = '\r\n"';
      fields[i++] = escapeCSV(e.id);
      fields[i++] = '",';
      fields[i++] = (e.amountCents / 100).toFixed(2);
      fields[i++] = ',"';
      fields[i++] = escapeCSV(e.category);
      fields[i++] = '","';
      fields[i++] = escapeCSV(e.subcategory);
      fields[i++] = '","';
      fields[i++] = escapeCSV(e.date);
      fields[i++] = '","';
      fields[i++] = escapeCSV(e.note);
      fields[i++] = '",';
      fields[i++] = e.createdAt;
      fields[i++] = ",";
      fields[i++] = e.updatedAt;
      if (i >= 4096) {
        chunks.push(fields.join(""));
        i = 0;
      }
    }
    fields.length = i;
    chunks.push(fields.join(""));
    return chunks.join("");
  }
  function same(a, b) {
    return [
      "amountCents",
      "category",
      "subcategory",
      "date",
      "note",
      "createdAt",
      "updatedAt",
    ].every((k) => a[k] === b[k]);
  }
  function previewImport(existing, incoming) {
    const map = new Map(),
      adds = [],
      conflicts = [];
    for (const e of existing) map.set(e.id, e);
    let duplicates = 0;
    for (const e of incoming) {
      const old = map.get(e.id);
      if (!old) adds.push(e);
      else if (same(old, e)) duplicates++;
      else
        conflicts.push({
          before: old,
          after: e,
          newer: e.updatedAt > old.updatedAt,
        });
    }
    return { adds, conflicts, duplicates };
  }
  function mergeCSV(state, incoming, updateNewer = false) {
    const p = previewImport(state.expenses, incoming), updates = new Map();
    if (updateNewer) for (const c of p.conflicts)
      if (c.newer) updates.set(c.after.id, c.after);
    if (updates.size) state.expenses = state.expenses.map((e) => updates.get(e.id) || e);
    if (p.adds.length) state.expenses = state.expenses.concat(p.adds);
    reconcileSubs(state);
    return { added: p.adds.length, updated: updates.size };
  }
  function makeBackup(state, profile) {
    return JSON.stringify(
      {
        format: "wallet-ios-pwa",
        version: profile ? 2 : 1,
        ...(profile ? { profile: { id: profile.id, name: profile.name } } : {}),
        exportedAt: new Date().toISOString(),
        data: validateState(state),
      },
      null,
      2,
    );
  }
  function readBackup(text) {
    return readBackupEnvelope(text).state;
  }
  function readBackupEnvelope(text) {
    const raw = JSON.parse(text);
    if (!raw || raw.format !== "wallet-ios-pwa" || ![1, 2].includes(raw.version))
      throw new Error("这不是支持的 Wallet 完整备份");
    if (raw.version === 2 && (!raw.profile ||
      typeof raw.profile.id !== "string" || !raw.profile.id ||
      typeof raw.profile.name !== "string" || !raw.profile.name.trim() ||
      raw.profile.name.length > 24)) throw new Error("备份中的用户信息无效");
    return { state: validateState(raw.data), profile: raw.version === 2
      ? { id: raw.profile.id, name: raw.profile.name } : null };
  }
  return {
    CATEGORIES,
    SUBS,
    HEADERS,
    clone,
    today,
    validDate,
    addDays,
    shiftMonth,
    monday,
    weekKey,
    weekStart,
    keyFor,
    range,
    previous,
    sameSpan,
    spanLabel,
    adjacentPeriod,
    periodLabel,
    periods,
    cents,
    money,
    newId,
    normalizeRecord,
    initialState,
    validateState,
    reconcileSubs,
    within,
    sum,
    breakdown,
    buckets,
    trend,
    csvRows,
    parseCSV,
    toCSV,
    previewImport,
    mergeCSV,
    makeBackup,
    readBackup,
    readBackupEnvelope,
  };
});
