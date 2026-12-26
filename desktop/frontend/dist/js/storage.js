/**
 * 存储适配器
 *
 * - localStorage：主存储（带 schema 版本号；解析失败时备份原始数据而非静默清空）
 * - 桌面文件桥：通过 Wails 绑定（window.go.main.App）读写 CSV、弹原生文件对话框
 * - 浏览器直接打开时桌面能力自动降级（isDesktop=false）
 */
(function (global) {
  'use strict';

  const KEYS = {
    expenses: 'wallet_expenses',
    subcategories: 'wallet_subcategories',
    budget: 'wallet_budget',
    schemaVersion: 'wallet_schema_version',
    csvPath: 'wallet_csv_path',
    csvVersion: 'wallet_csv_version',
    lastSync: 'wallet_last_sync_at',
    rev: 'wallet_expenses_rev',
    syncedRev: 'wallet_synced_rev'
  };
  const SCHEMA_VERSION = 1;

  function isDesktop() {
    return typeof window.go !== 'undefined' && !!(window.go.main && window.go.main.App);
  }

  function app() {
    return window.go.main.App;
  }

  function readJSON(key, valid) {
    const raw = localStorage.getItem(key);
    if (raw == null) return { value: null };
    try {
      const value = JSON.parse(raw);
      if (valid(value)) return { value };
    } catch { /* 保留损坏原文，避免覆盖 */ }
    const backup = key + '_corrupt_' + Date.now();
    try {
      localStorage.setItem(backup, raw);
      return { value: null, corrupt: true, backup };
    } catch {
      return { value: null, corrupt: true, backup: null };
    }
  }

  function validLedger(rows) {
    if (!Array.isArray(rows)) return false;
    const ids = new Set();
    let total = 0;
    for (const e of rows) {
      if (!e || !e.id || !['string', 'number'].includes(typeof e.id) || ids.has(String(e.id)) ||
          typeof e.category !== 'string' || !e.category.trim() ||
          (e.subcategory != null && typeof e.subcategory !== 'string') ||
          (e.note != null && typeof e.note !== 'string') ||
          !WalletCSV.validDate(e.date) || typeof e.amount !== 'number' || !WalletCSV.validAmount(e.amount)) return false;
      ids.add(String(e.id));
      total += WalletAggregate.cents(e.amount);
    }
    return total <= Number.MAX_SAFE_INTEGER && Math.round((total / 100) * 100) === total;
  }

  function loadExpenses() {
    const r = readJSON(KEYS.expenses, validLedger);
    return { list: r.value || [], corrupt: !!r.corrupt, backup: r.backup };
  }

  // 先提交小型元数据，主账本最后一次写入。超配额时回滚元数据，原账本保持不变。
  function transaction(entries) {
    const undo = [];
    try {
      for (const [key, value] of entries) {
        const previous = localStorage.getItem(key);
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, String(value));
        undo.push([key, previous]);
      }
    } catch (error) {
      for (const [key, value] of undo.reverse()) {
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      throw error;
    }
  }

  function saveExpenses(list, expected = getRev()) {
    if (expected !== getRev()) throw new Error('账本已在其他窗口更新，请重新打开');
    const revision = expected + 1;
    transaction([[KEYS.schemaVersion, SCHEMA_VERSION], [KEYS.rev, revision],
      [KEYS.expenses, JSON.stringify(list)]]);
    return revision;
  }

  function loadSubcategories() {
    return readJSON(KEYS.subcategories, value => value && typeof value === 'object' && !Array.isArray(value) &&
      Object.values(value).every(items => Array.isArray(items) && items.every(x => typeof x === 'string')));
  }

  function saveSubcategories(obj) {
    localStorage.setItem(KEYS.subcategories, JSON.stringify(obj));
  }

  function loadBudget() {
    return parseFloat(localStorage.getItem(KEYS.budget)) || 0;
  }

  function saveBudget(v) {
    localStorage.setItem(KEYS.budget, String(v));
  }

  // ---------- CSV 同步状态 ----------

  function getCsvPath() {
    return localStorage.getItem(KEYS.csvPath) || '';
  }

  function disconnectCsv() {
    transaction([[KEYS.csvPath, null], [KEYS.csvVersion, null], [KEYS.lastSync, null]]);
  }

  function getCsvVersion() {
    return localStorage.getItem(KEYS.csvVersion) || '';
  }

  function getLastSyncAt() {
    return parseInt(localStorage.getItem(KEYS.lastSync)) || 0;
  }

  // ---------- 手动同步的脏状态跟踪 ----------
  // rev：每次数据变动 +1（持久化）；syncedRev：最近一次成功同步时的 rev。
  // 两者不等即存在未同步修改，跨重启依然可判定。

  function getRev() {
    return parseInt(localStorage.getItem(KEYS.rev)) || 0;
  }

  function getSyncedRev() {
    return parseInt(localStorage.getItem(KEYS.syncedRev)) || 0;
  }

  function markSynced(path, version, revision, time) {
    if (revision !== getRev()) throw new Error('写盘期间账本已更新，请再次同步');
    transaction([[KEYS.csvPath, path], [KEYS.csvVersion, version], [KEYS.lastSync, time],
      [KEYS.syncedRev, revision]]);
  }

  // ---------- 桌面文件桥（Wails 绑定） ----------

  /**
   * 原生"另存为"对话框，返回所选路径（取消返回 ''）
   */
  function pickSavePath(defaultName) {
    return app().PickSaveCsv(defaultName || 'wallet-expenses.csv');
  }

  /**
   * 原生"打开文件"对话框，返回所选路径（取消返回 ''）
   */
  function pickOpenPath() {
    return app().PickOpenCsv();
  }

  function readTextFile(path) {
    return app().ReadTextFile(path);
  }

  function writeTextFile(path, content) {
    return app().WriteTextFile(path, content);
  }

  /** 在资源管理器中打开文件所在文件夹 */
  function revealFolder(path) {
    return app().RevealInExplorer(path);
  }

  /** 建议的默认同步路径（系统文档目录） */
  function defaultCsvPath() {
    return app().DefaultCsvPath();
  }

  /**
   * 浏览器模式的 CSV 导出下载
   */
  function downloadCSV(csvContent, filename) {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  global.WalletStorage = {
    KEYS,
    SCHEMA_VERSION,
    isDesktop,
    loadExpenses,
    saveExpenses,
    loadSubcategories,
    saveSubcategories,
    loadBudget,
    saveBudget,
    getCsvPath,
    disconnectCsv,
    getCsvVersion,
    getLastSyncAt,
    getRev,
    getSyncedRev,
    markSynced,
    pickSavePath,
    pickOpenPath,
    readTextFile,
    writeTextFile,
    revealFolder,
    defaultCsvPath,
    downloadCSV
  };
})(window);
