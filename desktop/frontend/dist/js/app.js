/**
 * Wallet 桌面版 - Vue 应用主体
 *
 * 功能与网页版对齐：四 Tab、记一笔/编辑、批量删除、子类别管理、预算、
 * 周报/月报/年报/总报（柱状/饼图 + 下钻 + 上期对比）、趋势（折线 + 占比环）。
 *
 * 相对原版的修复与增强：
 * - CSV 同步路径持久化，手动确认后写入（原版每次启动都要重选文件）
 * - localStorage 脏数据先备份再降级（原版解析失败会静默清空）
 * - alert/confirm 替换为应用内 Toast / 确认弹窗
 * - "全选"覆盖当前筛选的全部记录（原版只选最近 20 条）
 * - 删除支持 Toast 内撤销
 * - 图表随窗口尺寸自适应（ResizeObserver）
 */
(function () {
  'use strict';

  const { createApp, ref, shallowRef, computed, watch, onMounted, onUnmounted, nextTick } = Vue;

  const TOTAL_KEY = '总消费';

  const CATEGORY_CONFIG = {
    '餐饮': { icon: '🍜', color: '#f59e0b' },
    '交通': { icon: '🚗', color: '#3b82f6' },
    '购物': { icon: '🛒', color: '#ec4899' },
    '居住': { icon: '🏠', color: '#8b5cf6' },
    '娱乐': { icon: '🎮', color: '#10b981' },
    '医疗': { icon: '💊', color: '#ef4444' },
    '其他': { icon: '📦', color: '#6b7280' }
  };

  const DEFAULT_SUBCATEGORIES = {
    '餐饮': ['早餐', '午餐', '晚餐', '零食', '饮料'],
    '交通': ['打车', '公交', '地铁', '加油', '保险', '停车'],
    '购物': ['日用品', '网购', '服饰', '数码'],
    '居住': ['房租', '水电', '物业', '装修'],
    '娱乐': ['电影', '游戏', '旅游', '运动'],
    '医疗': ['门诊', '买药', '体检'],
    '其他': ['礼品', '捐赠', '其它']
  };

  const categories = Object.entries(CATEGORY_CONFIG).map(([name, config]) => ({
    name,
    icon: config.icon,
    color: config.color
  }));

  const tabs = [
    { id: 'home', name: '首页', icon: '🏠' },
    { id: 'add', name: '记一笔', icon: '✏️' },
    { id: 'report', name: '报表', icon: '📊' },
    { id: 'trend', name: '趋势', icon: '📈' }
  ];

  const periods = [
    { value: 'week', label: '周报' },
    { value: 'month', label: '月报' },
    { value: 'year', label: '年报' },
    { value: 'all', label: '总报' }
  ];

  createApp({
    setup() {
      // ---------- 基础状态 ----------
      const currentTab = ref('home');
      const expenses = shallowRef([]);
      const subcategories = ref({ ...DEFAULT_SUBCATEGORIES });
      const budget = ref(0);
      const loaded = ref(false);
      const fileInput = ref(null);

      // ---------- 报表状态 ----------
      const reportPeriod = ref('month');
      const reportChartType = ref('pie');
      const reportCategory = ref(TOTAL_KEY);
      const reportGranularity = ref('month');
      const reportSpecificPeriod = ref('');

      // ---------- 趋势状态 ----------
      const trendGranularity = ref('month');

      // ---------- 记账表单 ----------
      const expenseForm = ref({
        date: dayjs().format('YYYY-MM-DD'),
        amount: '',
        category: '',
        subcategory: '',
        note: ''
      });
      const editingId = ref(null);
      const showCustomSubcategory = ref(false);
      const customSubcategory = ref('');

      // ---------- 批量模式 ----------
      const batchMode = ref(false);
      const selectedExpenses = ref([]);
      const filterCategory = ref(null);
      const filterSubcategory = ref(null);

      // ---------- CSV 同步状态 ----------
      const csvPath = ref('');
      const csvSyncing = ref(false);
      const lastSyncAt = ref(0);
      // 手动同步：rev 随数据变动递增，syncedRev 记录最近一次成功同步的位置
      const rev = ref(0);
      const syncedRev = ref(0);
      const dirty = computed(() => rev.value !== syncedRev.value);

      // ---------- 弹窗 / Toast ----------
      const confirmModal = ref(null);
      const toasts = ref([]);
      let toastSeq = 0;

      const charts = WalletCharts.createChartManager();

      // ---------- Toast ----------
      function toast(message, type = 'info', options = {}) {
        const id = ++toastSeq;
        const t = {
          id,
          message,
          type,
          actionLabel: options.actionLabel || '',
          onAction: options.onAction || null,
          duration: options.duration || (options.actionLabel ? 6000 : 3000)
        };
        toasts.value.push(t);
        t.timer = setTimeout(() => dismissToast(id), t.duration);
      }

      function dismissToast(id) {
        const idx = toasts.value.findIndex((t) => t.id === id);
        if (idx !== -1) {
          clearTimeout(toasts.value[idx].timer);
          toasts.value.splice(idx, 1);
        }
      }

      function toastAction(t) {
        if (t.onAction) t.onAction();
        dismissToast(t.id);
      }

      // ---------- 确认弹窗 ----------
      function confirmDialog(opts) {
        if (confirmModal.value) return Promise.resolve(false);
        return new Promise((resolve) => {
          confirmModal.value = {
            title: opts.title || '确认',
            message: opts.message || '',
            confirmText: opts.confirmText || '确定',
            danger: !!opts.danger,
            resolve
          };
        });
      }

      function modalAnswer(yes) {
        if (!confirmModal.value) return;
        confirmModal.value.resolve(yes);
        confirmModal.value = null;
      }

      // ---------- 通用工具 ----------
      function generateId() {
        return Date.now().toString(36) + Math.random().toString(36).substring(2);
      }

      function formatAmount(amount) {
        return '¥' + (amount || 0).toFixed(2);
      }

      function formatDate(date) {
        return date;
      }

      function getCategoryIcon(category) {
        return CATEGORY_CONFIG[category]?.icon || '📦';
      }

      function getCategoryColor(category) {
        return CATEGORY_CONFIG[category]?.color || '#6b7280';
      }

      // ---------- 数据加载 / 保存 ----------
      const storageError = ref('');
      const readingFile = ref(false);
      let dirtyChain = Promise.resolve();

      function loadData() {
        try {
          const exp = WalletStorage.loadExpenses();
          expenses.value = exp.list;
          const subs = WalletStorage.loadSubcategories();
          if (subs.value) subcategories.value = { ...DEFAULT_SUBCATEGORIES, ...subs.value };
          if (exp.corrupt || subs.corrupt) {
            const problem = exp.corrupt ? exp : subs;
            storageError.value = (exp.corrupt ? '账本' : '子类别') + '数据异常，已停止写入。' +
              (problem.backup ? '原文已在本地备份，请先核对。' : '未能另存备份，原文仍保留。');
          }
          budget.value = WalletStorage.loadBudget();
          csvPath.value = WalletStorage.getCsvPath();
          lastSyncAt.value = WalletStorage.getLastSyncAt();
          rev.value = WalletStorage.getRev();
          syncedRev.value = WalletStorage.getSyncedRev();
          pushDirtyToShell();
        } catch {
          storageError.value = '无法读取本地存储，已停止写入。请检查系统权限和磁盘空间。';
        }
        loaded.value = true;
      }

      function saveExpenses(next) {
        if (storageError.value) return false;
        try {
          let sum = 0;
          for (const e of next) sum += WalletAggregate.cents(e.amount);
          if (!Number.isSafeInteger(sum) || Math.round(sum / 100 * 100) !== sum) {
            throw new Error('总金额超出精确到分的范围');
          }
          rev.value = WalletStorage.saveExpenses(next, rev.value);
          expenses.value = next;
          pushDirtyToShell();
          return true;
        } catch (error) {
          toast(error.name === 'QuotaExceededError' ? '存储空间不足，未保存。请先导出备份。' : '保存失败，原账本未变更。' + error.message, 'error');
          return false;
        }
      }

      function pushDirtyToShell() {
        if (!WalletStorage.isDesktop()) return;
        const needsAsk = dirty.value && !!csvPath.value;
        dirtyChain = dirtyChain.then(() => window.go.main.App.SetUnsynced(needsAsk))
          .catch(() => toast('更新退出提醒失败，请手动检查同步状态', 'error'));
      }

      function updateSubcategories(cat, subs) {
        const next = { ...subcategories.value, [cat]: subs };
        if (storageError.value) return false;
        try {
          WalletStorage.saveSubcategories(next);
          subcategories.value = next;
          return true;
        } catch {
          toast('未能保存子类别，请检查本地空间', 'error');
          return false;
        }
      }

      // ---------- CSV 同步（手动触发） ----------
      const csvConnected = computed(() => !!csvPath.value);
      const fileBusy = computed(() => csvSyncing.value || readingFile.value);
      const exitModal = ref(false);

      async function syncFile(path) {
        if (fileBusy.value || storageError.value || !path) return false;
        csvSyncing.value = true;
        try {
          const version = await window.go.main.App.CsvVersion(path);
          const expected = path === csvPath.value ? WalletStorage.getCsvVersion() : '';
          if (version !== expected && version !== 'missing') {
            const yes = await confirmDialog({
              title: expected ? '同步文件已在外部更改' : '确认覆盖现有文件',
              message: '将用本地账本完整替换 ' + path + '。如需保留其中的其他记录，请取消并先导入或选择新文件。',
              confirmText: '覆盖文件', danger: true
            });
            if (!yes) return false;
          }
          const revision = rev.value;
          if (revision !== WalletStorage.getRev()) throw new Error('账本已在其他窗口更新，请重新打开');
          const content = WalletCSV.buildCSVContent(expenses.value);
          const written = await window.go.main.App.WriteCsvIfUnchanged(path, content, version);
          const now = Date.now();
          WalletStorage.markSynced(path, written, revision, now);
          csvPath.value = path;
          lastSyncAt.value = now;
          syncedRev.value = revision;
          pushDirtyToShell();
          return true;
        } catch (e) {
          toast('CSV 同步未完成。' + e, 'error');
          return false;
        } finally {
          csvSyncing.value = false;
        }
      }

      async function configureCsv() {
        if (fileBusy.value || storageError.value) return;
        if (!WalletStorage.isDesktop()) {
          toast('浏览器模式请使用导出或导入 CSV', 'info');
          return;
        }
        let path;
        readingFile.value = true;
        try {
          const suggested = csvPath.value || await WalletStorage.defaultCsvPath();
          path = await WalletStorage.pickSavePath(suggested.split(/[\\/]/).pop());
        } catch (error) {
          toast('选择文件失败。' + error, 'error');
        } finally {
          readingFile.value = false;
        }
        if (path && await syncFile(path)) toast('同步文件已保存。之后请点击「同步」写入修改。', 'success');
      }

      async function disconnectCsv() {
        if (fileBusy.value) return;
        const yes = await confirmDialog({
          title: '断开 CSV 同步',
          message: '断开后保留本地账本及现有文件。确定断开？'
        });
        if (!yes) return;
        try {
          WalletStorage.disconnectCsv();
          csvPath.value = '';
          lastSyncAt.value = 0;
          pushDirtyToShell();
          toast('已断开 CSV 同步');
        } catch { toast('断开失败，请检查本地空间', 'error'); }
      }

      async function syncNow() {
        if (!csvPath.value) return configureCsv();
        if (await syncFile(csvPath.value)) toast('已同步到 CSV', 'success');
      }

      async function exitWithSync() {
        if (fileBusy.value) return;
        exitModal.value = false;
        if (await syncFile(csvPath.value) && !dirty.value) window.go.main.App.ResolveExit();
      }

      function exitWithoutSync() {
        if (fileBusy.value) return;
        exitModal.value = false;
        window.go.main.App.ResolveExit();
      }

      function openCsvFolder() {
        if (csvPath.value && WalletStorage.isDesktop()) {
          WalletStorage.revealFolder(csvPath.value).catch(() => toast('无法打开所在文件夹', 'error'));
        }
      }

      function lastSyncLabel() {
        return lastSyncAt.value ? dayjs(lastSyncAt.value).format('YYYY-MM-DD HH:mm:ss') : '从未';
      }

      // ---------- 导入/导出 ----------
      // 仅读取源文件。同步需从独立入口选择，导入错误、重复行和 ID 冲突均不会改写原文件。
      function importText(text) {
        const existing = new Set(expenses.value.map(x => String(x.id)));
        const { records, stats, invalidHeader } = WalletCSV.parseCSV(text, existing);
        if (invalidHeader) return toast('表头不符合 Wallet CSV 格式，未导入', 'error');
        if (records.length && !saveExpenses([...expenses.value, ...records])) return;
        toast(`导入 ${stats.successCount} 条，跳过重复 ID ${stats.duplicateCount} 条、无效 ${stats.invalidCount} 条。源文件未改动。`,
          stats.invalidCount ? 'error' : 'info', { duration: 6000 });
      }

      async function manualExport() {
        if (fileBusy.value || storageError.value) return;
        const filename = `expenses_${dayjs().format('YYYY-MM-DD_HHmmss')}.csv`;
        readingFile.value = true;
        try {
          if (WalletStorage.isDesktop()) {
            const picked = await WalletStorage.pickSavePath(filename);
            if (!picked) return;
            const version = await window.go.main.App.CsvVersion(picked);
            if (version !== 'missing' && !await confirmDialog({
              title: '覆盖已有文件', message: '将覆盖 ' + picked, confirmText: '覆盖', danger: true
            })) return;
            await window.go.main.App.WriteCsvIfUnchanged(picked, WalletCSV.buildCSVContent(expenses.value), version);
            toast('已导出：' + picked, 'success');
          } else {
            WalletStorage.downloadCSV(WalletCSV.buildCSVContent(expenses.value), filename);
          }
        } catch (error) {
          toast('导出失败。' + error, 'error');
        } finally { readingFile.value = false; }
      }

      async function triggerCSVImport() {
        if (fileBusy.value || storageError.value) return;
        if (!WalletStorage.isDesktop()) return fileInput.value?.click();
        readingFile.value = true;
        try {
          const picked = await WalletStorage.pickOpenPath();
          if (picked) importText(await WalletStorage.readTextFile(picked));
        } catch (e) { toast('导入失败。' + e, 'error'); }
        finally { readingFile.value = false; }
      }

      async function handleFileImport(e) {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file || fileBusy.value || storageError.value) return;
        if (file.size > 50 * 1024 * 1024) return toast('文件超过 50 MB', 'error');
        readingFile.value = true;
        try {
          importText(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
        } catch { toast('请检查文件内容及 UTF-8 编码', 'error'); }
        finally { readingFile.value = false; }
      }

      // ---------- 计算属性 ----------
      const query = ref('');
      const page = ref(1);
      const PAGE_SIZE = 20;
      const dates = ref({ start: '', end: '' });
      const today = ref(dayjs().format('YYYY-MM-DD'));
      const sorted = computed(() => [...expenses.value].sort((a,b) => a.date > b.date ? -1 : a.date < b.date ? 1 : 0));
      const currentSubcategories = computed(() => {
        const name = expenseForm.value.category;
        const subs = subcategories.value[name];
        const current = expenseForm.value.subcategory;
        const values = Array.isArray(subs) ? subs : [];
        return current && !values.includes(current) ? [...values, current] : values;
      });

      const filteredExpenses = computed(() => {
        const cat = filterCategory.value, sub = filterSubcategory.value;
        const term = query.value.trim().toLowerCase();
        const { start, end } = dates.value;
        if (!term && !cat && !sub && !start && !end) return sorted.value;
        return sorted.value.filter(e =>
          (!cat || e.category === cat) && (!sub || e.subcategory === sub) &&
          (!start || e.date >= start) && (!end || e.date <= end) &&
          (!term || [e.category, e.subcategory, e.note, e.date].some(x => x?.toLowerCase().includes(term)))
        );
      });
      const filterTotal = computed(() => WalletAggregate.sumAmounts(filteredExpenses.value));
      const pageCount = computed(() => Math.max(1, Math.ceil(filteredExpenses.value.length / PAGE_SIZE)));
      const filteredRecentExpenses = computed(() => filteredExpenses.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
      const availableFilterSubcategories = computed(() => {
        const cat = filterCategory.value;
        if (!cat) return [];
        const result = new Set();
        for (const e of expenses.value) if (e.category === cat && e.subcategory) result.add(e.subcategory);
        return Array.from(result).sort((a, b) => a.localeCompare(b, 'zh-CN'));
      });

      function clearFilters() {
        filterCategory.value = filterSubcategory.value = null;
        query.value = '';
        dates.value = { start: '', end: '' };
      }

      function turnPage(delta) {
        page.value = Math.min(pageCount.value, Math.max(1, page.value + delta));
        document.querySelector('.ledger')?.scrollIntoView({ block: 'start' });
      }

      const totals = computed(() => {
        const day = today.value, month = day.slice(0, 7), year = day.slice(0, 4);
        const { start, end } = WalletPeriods.getPeriodRange('week', '');
        const first = start.format('YYYY-MM-DD'), last = end.format('YYYY-MM-DD');
        let d = 0, w = 0, m = 0, y = 0;
        for (const row of expenses.value) {
          const n = WalletAggregate.cents(row.amount);
          if (row.date === day) d += n;
          if (row.date >= first && row.date <= last) w += n;
          if (row.date.startsWith(month)) m += n;
          if (row.date.startsWith(year)) y += n;
        }
        return { d: d / 100, w: w / 100, m: m / 100, y: y / 100 };
      });
      const todayTotal = computed(() => totals.value.d);
      const weekTotal = computed(() => totals.value.w);
      const currentMonthTotal = computed(() => totals.value.m);
      const yearTotal = computed(() => totals.value.y);

      const budgetProgress = computed(() => {
        if (budget.value <= 0) return 0;
        return (currentMonthTotal.value / budget.value) * 100;
      });

      const budgetProgressClass = computed(() => {
        const p = budgetProgress.value;
        if (p >= 100) return 'danger';
        if (p >= 80) return 'warning';
        return '';
      });

      const periodLabel = computed(() => {
        const labels = { week: '本周', month: '本月', year: '今年' };
        return labels[reportPeriod.value] || '';
      });

      const reportRows = computed(() => {
        const cat = reportCategory.value;
        const period = reportPeriod.value;
        const now = today.value;
        const range = period === 'all' ? null : WalletPeriods.getPeriodRange(period, reportSpecificPeriod.value);
        const start = range?.start.format('YYYY-MM-DD'), end = range?.end.format('YYYY-MM-DD');
        if (cat === TOTAL_KEY && !range) return expenses.value;
        return expenses.value.filter(e => (cat === TOTAL_KEY || e.category === cat) &&
          (!range || (e.date >= start && e.date <= end)));
      });
      const currentPeriodTotal = computed(() => WalletAggregate.sumAmounts(reportRows.value));
      const prevPeriodTotal = computed(() => {
        const now = today.value;
        const range = WalletPeriods.getPrevPeriodRange(reportPeriod.value, reportSpecificPeriod.value);
        if (!range) return 0;
        const first = range.start.format('YYYY-MM-DD'), last = range.end.format('YYYY-MM-DD');
        const cat = reportCategory.value;
        return WalletAggregate.sumAmounts(expenses.value.filter(e =>
          e.date >= first && e.date <= last && (cat === TOTAL_KEY || e.category === cat)));
      });
      const periodChange = computed(() => prevPeriodTotal.value === 0 ? null :
        (currentPeriodTotal.value / prevPeriodTotal.value - 1) * 100);
      const availablePeriods = computed(() => {
        const now = today.value;
        return reportPeriod.value === 'all' ? [] : WalletPeriods.getAvailablePeriods(
          expenses.value.map(e => e.date), reportPeriod.value
        );
      });
      const specificPeriodLabel = computed(() =>
        WalletPeriods.getSpecificPeriodLabel(reportSpecificPeriod.value, reportPeriod.value));
      const expanded = ref('');
      const detailPage = ref(1);
      const pieData = computed(() => WalletAggregate.getCategoryPieData(
        reportRows.value, categories, subcategories.value, reportCategory.value));
      const details = computed(() => expanded.value ?
        reportRows.value.filter(e => WalletAggregate.keyFor(e, reportCategory.value) === expanded.value)
          .sort((a,b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0) : []);
      const detailRows = computed(() => details.value.slice((detailPage.value - 1) * PAGE_SIZE, detailPage.value * PAGE_SIZE));
      function drill(name) {
        if (reportCategory.value === TOTAL_KEY) reportCategory.value = name;
        else {
          expanded.value = expanded.value === name ? '' : name;
          detailPage.value = 1;
        }
      }

      // ---------- 记一笔 / 编辑 ----------
      function selectCategory(name) {
        expenseForm.value.category = name;
        expenseForm.value.subcategory = '';
        showCustomSubcategory.value = false;
      }

      let returnTab = 'home';
      function switchTab(tab) {
        if (tab === currentTab.value) return;
        currentTab.value = tab;
        nextTick(() => {
          if (tab === 'add') document.querySelector('#amount')?.focus();
        });
      }

      function saveExpense() {
        const f = expenseForm.value;
        if (showCustomSubcategory.value && customSubcategory.value.trim() && !confirmAddSubcategory()) return;
        if (!f.category || (!f.subcategory && !editingId.value)) return toast('请选择主类别和子类别', 'error');
        if (!WalletCSV.validAmount(f.amount)) return toast('请输入大于零且最多两位小数的金额', 'error');
        if (!WalletCSV.validDate(f.date)) return toast('请输入有效日期', 'error');
        const amount = Number(f.amount);
        const now = Date.now();
        if (editingId.value) {
          const index = expenses.value.findIndex(e => e.id === editingId.value);
          if (index < 0) return toast('此记录已被删除，请取消编辑', 'error');
          const next = expenses.value.slice();
          next[index] = { ...next[index], ...f, amount, updatedAt: now };
          if (!saveExpenses(next)) return;
          cancelEdit();
          toast('修改已保存', 'success');
        } else {
          const record = { ...f, id: generateId(), amount, createdAt: now, updatedAt: now };
          if (!saveExpenses([...expenses.value, record])) return;
          resetForm();
          toast('已添加记录，可继续记下一笔', 'success');
          nextTick(() => document.querySelector('#amount')?.focus());
        }
      }

      function editExpense(expense) {
        if (batchMode.value) return;
        returnTab = currentTab.value;
        editingId.value = expense.id;
        expenseForm.value = {
          date: expense.date,
          amount: expense.amount,
          category: expense.category,
          subcategory: expense.subcategory,
          note: expense.note || ''
        };
        showCustomSubcategory.value = false;
        customSubcategory.value = '';
        switchTab('add');
      }

      /** 删除后允许 Toast 内撤销 */
      function stashForUndo(records, noun) {
        toast(`已删除 ${noun}`, 'info', {
          actionLabel: '撤销',
          onAction: () => {
            const ids = new Set(expenses.value.map(x => String(x.id)));
            if (records.some(x => ids.has(String(x.id)))) return toast('存在重复 ID，未执行撤销', 'error');
            if (!saveExpenses([...expenses.value, ...records])) return;
            toast('已恢复', 'success');
          }
        });
      }

      /** @returns {Promise<boolean>} 是否确实删除 */
      async function deleteExpense(id) {
        const idx = expenses.value.findIndex((e) => e.id === id);
        if (idx === -1) return false;
        const record = expenses.value[idx];
        const yes = await confirmDialog({
          title: '删除记录',
          message: `确定删除这条记录吗？（${record.category}-${record.subcategory} ${formatAmount(record.amount)}）`,
          confirmText: '删除',
          danger: true
        });
        if (!yes) return false;
        if (!saveExpenses(expenses.value.filter(e => e.id !== id))) return false;
        selectedExpenses.value = selectedExpenses.value.filter(x => x !== id);
        stashForUndo([record], '1 条记录');
        return true;
      }

      async function deleteCurrentExpense() {
        if (!editingId.value) return;
        const id = editingId.value;
        const deleted = await deleteExpense(id);
        // 仅在确实删除后退出编辑态；用户取消弹窗时停留在编辑页
        if (deleted) {
          cancelEdit();
        }
      }

      function cancelEdit() {
        editingId.value = null;
        resetForm();
        switchTab(returnTab);
      }

      function resetForm() {
        expenseForm.value = {
          date: dayjs().format('YYYY-MM-DD'),
          amount: '',
          category: '',
          subcategory: '',
          note: ''
        };
        showCustomSubcategory.value = false;
        customSubcategory.value = '';
      }

      // ---------- 批量模式 ----------
      function toggleSelect(id) {
        const idx = selectedExpenses.value.indexOf(id);
        if (idx === -1) {
          selectedExpenses.value.push(id);
        } else {
          selectedExpenses.value.splice(idx, 1);
        }
      }

      async function batchDelete() {
        if (selectedExpenses.value.length === 0) {
          toast('请先选择要删除的记录', 'error');
          return;
        }
        const count = selectedExpenses.value.length;
        const yes = await confirmDialog({
          title: '批量删除',
          message: `确定删除选中的 ${count} 条记录吗？`,
          confirmText: '删除',
          danger: true
        });
        if (!yes) return;
        const ids = new Set(selectedExpenses.value);
        const removed = [], kept = [];
        for (const e of expenses.value) (ids.has(e.id) ? removed : kept).push(e);
        if (!saveExpenses(kept)) return;
        exitBatchMode();
        stashForUndo(removed, `${count} 条记录`);
      }

      function exitBatchMode() {
        batchMode.value = false;
        selectedExpenses.value = [];
      }

      async function cancelBatch() {
        if (selectedExpenses.value.length > 0) {
          const yes = await confirmDialog({
            title: '退出批量删除',
            message: '确定退出批量删除吗？已选择的记录将被清除。',
            danger: true
          });
          if (!yes) return;
        }
        exitBatchMode();
      }

      function enterBatchMode() {
        batchMode.value = true;
        selectedExpenses.value = [];
      }

      /** 修复：全选覆盖当前筛选下的全部记录（原版只选最近 20 条） */
      function selectAllInFilter() {
        selectedExpenses.value = filteredExpenses.value.map((e) => e.id);
        if (filteredExpenses.value.length > filteredRecentExpenses.value.length) {
          toast(`已选择全部 ${filteredExpenses.value.length} 条（每页显示 20 条）`, 'info');
        }
      }

      function deselectAll() {
        selectedExpenses.value = [];
      }

      function toggleCategoryFilter(category) {
        filterCategory.value = filterCategory.value === category ? null : category;
      }

      function setSubcategoryFilter(subcategory) {
        filterSubcategory.value = subcategory;
      }

      function toggleSubcategoryFilter(subcategory) {
        filterSubcategory.value = filterSubcategory.value === subcategory ? null : subcategory;
      }

      watch(filterCategory, () => {
        filterSubcategory.value = null;
      });

      // 筛选变化时，剔除已不可见的选中项
      watch(pageCount, count => { page.value = Math.min(page.value, count); });
      watch([filterCategory, filterSubcategory, query, () => dates.value.start, () => dates.value.end], () => {
        page.value = 1;
        if (!batchMode.value) return;
        const visibleIds = new Set(filteredExpenses.value.map((e) => e.id));
        selectedExpenses.value = selectedExpenses.value.filter((id) => visibleIds.has(id));
      });

      // ---------- 子类别管理 ----------
      async function deleteSubcategory(mainCat, sub) {
        const hasRecords = expenses.value.some(
          (e) => e.category === mainCat && e.subcategory === sub
        );
        if (hasRecords) {
          toast(`"${sub}" 类别下有消费记录，无法删除`, 'error');
          return;
        }
        const yes = await confirmDialog({
          title: '删除子类别',
          message: `确定删除主类别「${mainCat}」下的「${sub}」吗？`,
          confirmText: '删除',
          danger: true
        });
        if (!yes) return;
        const subs = subcategories.value[mainCat];
        const index = subs.indexOf(sub);
        if (index > -1) {
          if (updateSubcategories(mainCat, subs.filter(s => s !== sub)) &&
              expenseForm.value.category === mainCat && expenseForm.value.subcategory === sub) {
            expenseForm.value.subcategory = '';
          }
        }
      }

      function confirmAddSubcategory() {
        const sub = customSubcategory.value.trim();
        const mainCat = expenseForm.value.category;
        if (!mainCat || !sub) return false;
        const current = subcategories.value[mainCat];
        const list = Array.isArray(current) ? current : [];
        if (!list.includes(sub) && !updateSubcategories(mainCat, [...list, sub])) return false;
        expenseForm.value.subcategory = sub;
        customSubcategory.value = '';
        showCustomSubcategory.value = false;
        return true;
      }

      function saveBudget() {
        try {
          if (budget.value !== 0 && !WalletCSV.validAmount(budget.value)) {
            budget.value = WalletStorage.loadBudget();
            return toast('预算必须为非负金额且最多两位小数', 'error');
          }
          WalletStorage.saveBudget(budget.value);
          toast('已保存月预算', 'success');
        } catch { toast('预算未保存，请检查存储空间', 'error'); }
      }

      // ---------- 报表和趋势 ----------
      function drawReport() {
        if (reportChartType.value === 'pie') {
          charts.render('pieChart', WalletCharts.pieOption(pieData.value), p => drill(p.name));
        } else {
          const all = reportPeriod.value === 'all';
          const data = all
            ? WalletAggregate.getAllTimeChartData(expenses.value, categories, subcategories.value,
                reportCategory.value, reportGranularity.value)
            : WalletAggregate.getChartDataForPeriod(reportRows.value, categories, subcategories.value,
                reportCategory.value, reportPeriod.value, reportSpecificPeriod.value);
          const labels = all ? data.labels : data.labels.map(x =>
            (reportPeriod.value === 'year' ? x : x.slice(5)).replace('-', '/'));
          charts.render('barChart', WalletCharts.barOption(data, labels, reportPeriod.value !== 'year'),
            p => { if (p.componentType === 'series') drill(p.seriesName); });
        }
      }

      watch(reportPeriod, () => { reportSpecificPeriod.value = ''; }, { flush: 'sync' });
      watch([reportPeriod, reportSpecificPeriod, reportCategory], () => { expanded.value = ''; });
      watch(details, rows => {
        detailPage.value = Math.max(1, Math.min(detailPage.value, Math.ceil(rows.length / PAGE_SIZE)));
        if (!rows.length) expanded.value = '';
      });
      // 每个图表保留最后一次有效输入。隐藏时不重绘，返回时保留图例和缩放。
      const rendered = new Map();
      function drawOnce(key, inputs, draw) {
        const prev = rendered.get(key);
        if (prev && inputs.every((v, i) => v === prev[i])) return;
        draw();
        rendered.set(key, inputs);
      }
      function refreshCharts() {
        if (document.hidden) return;
        const inputs = [rev.value, today.value];
        if (currentTab.value === 'report') {
          drawOnce(reportChartType.value, inputs.concat(reportCategory.value, reportPeriod.value,
            reportSpecificPeriod.value, reportGranularity.value, subcategories.value), drawReport);
        } else if (currentTab.value === 'trend') {
          drawOnce('trend', inputs.concat(trendGranularity.value), () => {
            const { labels, data } = WalletAggregate.getTrendData(expenses.value, trendGranularity.value);
            charts.render('trendChart', WalletCharts.trendOption(labels, data));
          });
          drawOnce('year', inputs, () => {
            const data = WalletAggregate.getYearPieData(expenses.value, categories);
            charts.render('categoryChart', WalletCharts.pieOption(data));
          });
        }
      }

      watch([currentTab, rev, today, reportPeriod, reportChartType, reportCategory, reportGranularity,
        reportSpecificPeriod, trendGranularity, subcategories], refreshCharts, { flush: 'post' });

      let midnight;
      function resume() {
        clearTimeout(midnight);
        if (document.hidden) return;
        today.value = dayjs().format('YYYY-MM-DD');
        midnight = setTimeout(resume, dayjs().add(1, 'day').startOf('day').diff(dayjs()) + 50);
        nextTick(refreshCharts);
      }

      function keydown(e) {
        if (e.key === 'Escape') {
          if (exitModal.value) exitModal.value = false;
          else if (confirmModal.value) modalAnswer(false);
        }
      }
      let previousFocus;
      watch(() => !!confirmModal.value || exitModal.value, open => {
        if (open) previousFocus = document.activeElement;
        nextTick(() => {
          const target = open ? document.querySelector('.modal button') : previousFocus;
          target?.focus({ preventScroll: true });
        });
      });

      let stopExit;
      onMounted(() => {
        loadData();
        resume();
        document.addEventListener('visibilitychange', resume);
        document.addEventListener('keydown', keydown);
        if (WalletStorage.isDesktop() && window.runtime?.EventsOn) {
          stopExit = window.runtime.EventsOn('ask-before-exit', () => {
            if (!confirmModal.value && !fileBusy.value) exitModal.value = true;
          });
        }
      });

      onUnmounted(() => {
        clearTimeout(midnight);
        document.removeEventListener('visibilitychange', resume);
        document.removeEventListener('keydown', keydown);
        stopExit?.();
        for (const t of toasts.value) clearTimeout(t.timer);
        charts.disposeAll();
      });

      return {
        // 常量
        categories,
        tabs,
        periods,
        TOTAL_KEY,
        // 状态
        currentTab,
        expenses,
        subcategories,
        budget,
        reportPeriod,
        reportChartType,
        reportCategory,
        reportGranularity,
        reportSpecificPeriod,
        trendGranularity,
        expenseForm,
        editingId,
        showCustomSubcategory,
        customSubcategory,
        batchMode,
        selectedExpenses,
        filterCategory,
        filterSubcategory,
        csvConnected,
        csvPath,
        csvSyncing,
        lastSyncAt,
        dirty,
        exitModal,
        loaded,
        fileInput,
        confirmModal,
        toasts,
        // 计算属性
        currentSubcategories,
        filteredExpenses,
        availableFilterSubcategories,
        filteredRecentExpenses,
        todayTotal,
        weekTotal,
        currentMonthTotal,
        yearTotal,
        budgetProgress,
        budgetProgressClass,
        periodLabel,
        specificPeriodLabel,
        currentPeriodTotal,
        prevPeriodTotal,
        periodChange,
        availablePeriods,
        storageError, fileBusy, reportRows, expanded, details, detailRows, detailPage, PAGE_SIZE, drill, pieData,
        query, dates, page, pageCount, filterTotal, clearFilters, turnPage,
        // 方法
        formatAmount,
        formatDate,
        getCategoryIcon,
        getCategoryColor,
        selectCategory,
        switchTab,
        saveExpense,
        editExpense,
        deleteExpense,
        deleteCurrentExpense,
        cancelEdit,
        toggleSelect,
        batchDelete,
        cancelBatch,
        enterBatchMode,
        selectAllInFilter,
        deselectAll,
        toggleCategoryFilter,
        setSubcategoryFilter,
        toggleSubcategoryFilter,
        saveBudget,
        deleteSubcategory,
        confirmAddSubcategory,
        manualExport,
        disconnectCsv,
        configureCsv,
        syncNow,
        openCsvFolder,
        lastSyncLabel,
        triggerCSVImport,
        handleFileImport,
        toast,
        dismissToast,
        toastAction,
        modalAnswer,
        exitWithSync,
        exitWithoutSync
      };
    }
  }).mount('#app');
})();
