/** 按本地日历日期分桶，统一以分累加。 */
(function (global) {
  'use strict';

  const SUBCATEGORY_COLORS = [
    '#f59e0b', '#3b82f6', '#ec4899', '#8b5cf6', '#10b981', '#ef4444',
    '#06b6d4', '#84cc16', '#f97316', '#6366f1', '#14b8a6', '#eab308',
    '#a855f7', '#22c55e', '#0ea5e9', '#d946ef', '#64748b', '#fb923c'
  ];

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function cents(amount) {
    return Math.round(amount * 100);
  }

  function sumAmounts(list) {
    return list.reduce((sum, e) => sum + cents(e.amount), 0) / 100;
  }

  const TOTAL = '总消费';
  function palette(index) {
    return SUBCATEGORY_COLORS[index] || `hsl(${Math.round(index * 137.508) % 360}, 70%, 62%)`;
  }

  // CSV 中未配置的类别也要统计。Map 允许用户类别名与原型属性同名。
  function seriesFor(categories, subcategories, category) {
    const series = new Map();
    if (category === TOTAL) {
      for (const item of categories) series.set(item.name, item.color);
    } else if (Array.isArray(subcategories[category])) {
      for (const sub of subcategories[category]) series.set(sub, palette(series.size));
    }
    return series;
  }

  function keyFor(row, category) {
    return category === TOTAL ? row.category : row.subcategory || '未分类';
  }

  function bars(rows, categories, subs, category, start, end, unit) {
    const fmt = { day: 'YYYY-MM-DD', month: 'YYYY-MM', year: 'YYYY' }[unit];
    const labels = [];
    const index = new Map();
    const colors = seriesFor(categories, subs, category);
    const data = new Map();
    for (let d = start; d <= end; d = d.add(1, unit)) {
      const key = d.format(fmt);
      index.set(key, labels.length);
      labels.push(key);
    }
    for (const row of rows) {
      if (category !== TOTAL && row.category !== category) continue;
      const i = index.get(row.date.slice(0, fmt.length));
      if (i === undefined) continue;
      const name = keyFor(row, category);
      if (!colors.has(name)) colors.set(name, palette(colors.size));
      if (!data.has(name)) data.set(name, new Array(labels.length).fill(0));
      data.get(name)[i] += cents(row.amount);
    }
    return {
      labels,
      datasets: Array.from(colors, ([name, color]) => ({
        name,
        data: data.has(name) ? data.get(name).map(n => n / 100) : new Array(labels.length).fill(0),
        itemStyle: { color }
      }))
    };
  }

  function getChartDataForPeriod(rows, categories, subs, category, period, specificPeriod) {
    const { start, end } = WalletPeriods.getPeriodRange(period, specificPeriod);
    return bars(rows, categories, subs, category, start, end, period === 'year' ? 'month' : 'day');
  }

  function getAllTimeChartData(rows, categories, subs, category, granularity) {
    if (!rows.length) return { labels: [], datasets: [] };
    let first = rows[0].date;
    let last = first;
    for (const row of rows) {
      if (row.date < first) first = row.date;
      if (row.date > last) last = row.date;
    }
    const unit = granularity === 'month' ? 'month' : 'year';
    return bars(rows, categories, subs, category, dayjs(first).startOf(unit), dayjs(last), unit);
  }

  function getCategoryPieData(rows, categories, subs, category) {
    const colors = seriesFor(categories, subs, category);
    const totals = new Map();
    for (const row of rows) {
      if (category !== TOTAL && row.category !== category) continue;
      const name = keyFor(row, category);
      if (!colors.has(name)) colors.set(name, palette(colors.size));
      totals.set(name, (totals.get(name) || 0) + cents(row.amount));
    }
    return Array.from(totals, ([name, value]) => ({
      name, value: value / 100, itemStyle: { color: colors.get(name) }
    })).filter(item => item.value > 0).sort((a, b) => b.value - a.value);
  }

  // 近 8 周、12 个月或 5 年，只遍历一次账本。按本地自然日生成周，跨夏令时同样适用。
  function getTrendData(rows, unit) {
    const n = { week: 8, month: 12, year: 5 }[unit];
    const start = dayjs().startOf(unit).subtract(n - 1, unit);
    const labels = [];
    const data = new Array(n).fill(0);
    const index = new Map();
    const fmt = { week: 'YYYY-MM-DD', month: 'YYYY-MM', year: 'YYYY' }[unit];
    for (let i = 0; i < n; i++) {
      const d = start.add(i, unit);
      labels.push(d.format({ week: 'MM/DD', month: 'YYYY/MM', year: 'YYYY' }[unit]));
      if (unit === 'week') {
        for (let j = 0; j < 7; j++) index.set(d.add(j, 'day').format(fmt), i);
      } else index.set(d.format(fmt), i);
    }
    for (const row of rows) {
      const i = index.get(row.date.slice(0, fmt.length));
      if (i !== undefined) data[i] += cents(row.amount);
    }
    return { labels, data: data.map(n => n / 100) };
  }

  function getYearPieData(rows, categories) {
    const year = dayjs().format('YYYY');
    return getCategoryPieData(rows.filter(e => e.date.startsWith(year)), categories, {}, TOTAL);
  }

  global.WalletAggregate = {
    SUBCATEGORY_COLORS, round2, cents, sumAmounts, keyFor,
    getChartDataForPeriod, getAllTimeChartData, getCategoryPieData, getTrendData, getYearPieData
  };
})(window);
