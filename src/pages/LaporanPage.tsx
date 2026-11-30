import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  FileSpreadsheet,
  FileText,
  Loader2,
  PiggyBank,
  Search,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AccountTypeIcon, CategoryIcon } from '../components/CategoryIcon';
import { TransactionFeed } from '../components/TransactionFeed';
import { useAccounts } from '../hooks/useAccounts';
import { useAuth } from '../hooks/useAuth';
import { useCategories } from '../hooks/useCategories';
import { resolveDisplayName, usePreferences } from '../hooks/usePreferences';
import { useTheme } from '../hooks/useTheme';
import { useTransactions } from '../hooks/useTransactions';
import { formatIDR, getLocalDateKey } from '../lib/supabase';
import type { Category } from '../types/database';
import {
  buildBankStatementLedger,
  computeDailyCashflowTrend,
  computeReportSummary,
  filterTransactions,
  RECONCILE_CATEGORY_ID,
  type OperationalScope,
} from '../utils/reportAggregator';

type PeriodPreset =
  | 'this_month'
  | 'last_month'
  | 'last_7_days'
  | 'last_30_days'
  | 'all'
  | 'custom';

const PERIOD_PRESETS: { key: PeriodPreset; label: string }[] = [
  { key: 'this_month', label: 'Bulan Ini' },
  { key: 'last_month', label: 'Bulan Lalu' },
  { key: 'last_7_days', label: '7 Hari' },
  { key: 'last_30_days', label: '30 Hari' },
  { key: 'all', label: 'Semua' },
  { key: 'custom', label: 'Kustom' },
];

const SCOPE_OPTIONS: { key: OperationalScope; label: string }[] = [
  { key: 'all', label: 'Semua' },
  { key: 'operational', label: 'Operasional' },
  { key: 'non_operational', label: 'Non-Operasional' },
];

const CHART_COLORS = [
  '#F43F5E',
  '#F59E0B',
  '#10B981',
  '#38BDF8',
  '#8B5CF6',
  '#FB923C',
  '#14B8A6',
  '#64748B',
] as const;

function formatCompactAxisIDR(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    const jt = abs / 1_000_000;
    const formatted = Number.isInteger(jt) ? String(jt) : jt.toFixed(1).replace('.', ',');
    return `${sign}Rp ${formatted}jt`;
  }
  if (abs >= 1_000) {
    return `${sign}Rp ${Math.round(abs / 1_000)}rb`;
  }
  return `${sign}Rp ${abs}`;
}

function getPresetBounds(preset: Exclude<PeriodPreset, 'custom'>): {
  start: string | null;
  end: string | null;
} {
  const now = new Date();
  if (preset === 'all') return { start: null, end: null };
  if (preset === 'this_month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { start: getLocalDateKey(start), end: getLocalDateKey(end) };
  }
  if (preset === 'last_month') {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    return { start: getLocalDateKey(start), end: getLocalDateKey(end) };
  }
  const daysBack = preset === 'last_7_days' ? 6 : 29;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
  return { start: getLocalDateKey(start), end: getLocalDateKey(now) };
}

export function LaporanPage() {
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { savedDisplayName, savingsMeta } = usePreferences();
  const { accounts, mainAccounts, pockets, pocketsByParent, accountMap } = useAccounts();
  const { categories } = useCategories();
  const { transactions, loading, error, refetch, deleteTransaction } = useTransactions();
  const { resolvedTheme } = useTheme();

  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('this_month');
  const [customStart, setCustomStart] = useState(() => getPresetBounds('this_month').start ?? '');
  const [customEnd, setCustomEnd] = useState(() => getPresetBounds('this_month').end ?? '');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('all');
  const [includeChildPockets, setIncludeChildPockets] = useState(true);
  const [operationalScope, setOperationalScope] = useState<OperationalScope>('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    () => searchParams.get('categoryId') || 'all',
  );

  useEffect(() => {
    const paramCat = searchParams.get('categoryId');
    if (paramCat) {
      setSelectedCategoryId(paramCat);
    }
  }, [searchParams]);
  const [searchQuery, setSearchQuery] = useState('');
  const [exportingKind, setExportingKind] = useState<'pdf' | 'excel' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const categoryMap = useMemo(() => {
    const map: Record<string, Category> = {};
    for (const c of categories) map[c.id] = c;
    return map;
  }, [categories]);

  const { startDate, endDate } = useMemo(() => {
    if (periodPreset === 'custom') {
      return {
        startDate: customStart || null,
        endDate: customEnd || null,
      };
    }
    const bounds = getPresetBounds(periodPreset);
    return { startDate: bounds.start, endDate: bounds.end };
  }, [periodPreset, customStart, customEnd]);

  const selectableFilterAccounts = useMemo(() => {
    const list: { id: string; label: string; isPocket: boolean }[] = [];
    for (const main of mainAccounts) {
      list.push({ id: main.id, label: main.name, isPocket: false });
      for (const pocket of pocketsByParent[main.id] ?? []) {
        list.push({ id: pocket.id, label: pocket.name, isPocket: true });
      }
    }
    return list;
  }, [mainAccounts, pocketsByParent]);

  const selectedMainHasPockets =
    selectedAccountId !== 'all' && (pocketsByParent[selectedAccountId] ?? []).length > 0;

  const targetAccounts = useMemo(() => {
    if (selectedAccountId === 'all') {
      return accounts.filter((a) => !a.is_archived);
    }
    const base = accountMap[selectedAccountId];
    if (!base) return [];
    if (includeChildPockets && base.parent_account_id === null) {
      return [base, ...(pocketsByParent[base.id] ?? [])];
    }
    return [base];
  }, [selectedAccountId, accounts, accountMap, includeChildPockets, pocketsByParent]);

  const baseFiltered = useMemo(
    () =>
      filterTransactions(
        transactions,
        {
          startDate,
          endDate,
          accountId: selectedAccountId,
          includeChildPockets,
          operationalScope,
        },
        accounts,
        categories,
      ),
    [
      transactions,
      startDate,
      endDate,
      selectedAccountId,
      includeChildPockets,
      operationalScope,
      accounts,
      categories,
    ],
  );

  const summary = useMemo(
    () => computeReportSummary(baseFiltered, accounts, categories),
    [baseFiltered, accounts, categories],
  );

  const ledgerTransactions = useMemo(
    () =>
      filterTransactions(
        baseFiltered,
        {
          categoryId: selectedCategoryId,
          searchQuery,
        },
        accounts,
        categories,
      ),
    [baseFiltered, selectedCategoryId, searchQuery, accounts, categories],
  );

  const dailyTrend = useMemo(
    () => computeDailyCashflowTrend(ledgerTransactions, startDate, endDate),
    [ledgerTransactions, startDate, endDate],
  );

  const activePeriodLabel =
    periodPreset === 'custom'
      ? `${customStart || '-'} s/d ${customEnd || '-'}`
      : (PERIOD_PRESETS.find((p) => p.key === periodPreset)?.label ?? 'Bulan Ini');
  const activeScopeLabel =
    SCOPE_OPTIONS.find((s) => s.key === operationalScope)?.label ?? 'Semua';
  const activeAccountLabel = useMemo(() => {
    if (selectedAccountId === 'all') return 'Semua Rekening';
    const name = accountMap[selectedAccountId]?.name ?? 'Rekening';
    return selectedMainHasPockets && includeChildPockets ? `${name} (+ Pocket)` : name;
  }, [selectedAccountId, accountMap, selectedMainHasPockets, includeChildPockets]);

  const activeCategoryName =
    selectedCategoryId === 'all'
      ? null
      : selectedCategoryId === RECONCILE_CATEGORY_ID
        ? 'Penyesuaian Saldo'
        : (summary.expenseByCategory.find((c) => c.categoryId === selectedCategoryId)?.categoryName ??
          categoryMap[selectedCategoryId]?.name ??
          'Tanpa Kategori');

  async function handleExportExcel() {
    setExportingKind('excel');
    setExportError(null);
    try {
      const { exportFinancialReportXlsx } = await import('../utils/excelExporter');
      await exportFinancialReportXlsx({
        transactions: ledgerTransactions,
        allAccounts: accounts,
        allCategories: categories,
        savingsMeta,
        filterLabel: activePeriodLabel,
        accountFilterLabel: activeAccountLabel,
        scopeLabel: activeScopeLabel,
      });
    } catch {
      setExportError('Gagal membuat file Excel. Silakan coba lagi.');
    } finally {
      setExportingKind(null);
    }
  }

  async function handleExportPdf() {
    setExportingKind('pdf');
    setExportError(null);
    try {
      const { exportBankStatementPdf } = await import('../utils/pdfStatementExporter');
      const ledgerSummary = computeReportSummary(ledgerTransactions, accounts, categories);
      const statement = buildBankStatementLedger({
        allTransactions: transactions,
        filteredTransactions: ledgerTransactions,
        targetAccounts,
        startDate,
        endDate,
        allAccounts: accounts,
        allCategories: categories,
      });

      await exportBankStatementPdf({
        statement,
        summary: ledgerSummary,
        pockets,
        allAccounts: accounts,
        savingsMeta,
        ownerName: resolveDisplayName(user?.email, savedDisplayName),
        periodLabel: activePeriodLabel,
        accountLabel: activeAccountLabel,
        scopeLabel: activeScopeLabel,
        isFilteredView: selectedCategoryId !== 'all' || Boolean(searchQuery.trim()),
      });
    } catch {
      setExportError('Gagal membuat file PDF E-Statement. Silakan coba lagi.');
    } finally {
      setExportingKind(null);
    }
  }

  const chartTheme =
    resolvedTheme === 'dark'
      ? {
          bg: '#18181B',
          border: '#27272A',
          text: '#FAFAFA',
          grid: '#27272A',
          axis: '#A1A1AA',
          income: '#10B981',
          expense: '#F43F5E',
        }
      : {
          bg: '#FFFFFF',
          border: '#E2E8F0',
          text: '#0F172A',
          grid: '#E2E8F0',
          axis: '#64748B',
          income: '#059669',
          expense: '#E11D48',
        };

  const hasTrendActivity = useMemo(
    () => dailyTrend.some((point) => point.income > 0 || point.expense > 0),
    [dailyTrend],
  );

  return (
    <div className="space-y-2.5 sm:space-y-4">
      {/* Action Header with Dual Export Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <p className="text-[11px] sm:text-xs text-muted">
          Analisis arus kas, tren harian &amp; e-statement
        </p>

        <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleExportPdf()}
            disabled={exportingKind !== null || loading}
            className="min-h-[38px] sm:min-h-[42px] px-3 rounded-xl bg-income text-white dark:text-[#09090B] text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-card hover:opacity-90 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
          >
            {exportingKind === 'pdf' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FileText className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{exportingKind === 'pdf' ? 'Menyiapkan...' : 'Export PDF'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExportExcel()}
            disabled={exportingKind !== null || loading}
            className="min-h-[38px] sm:min-h-[42px] px-3 rounded-xl bg-surface border border-hairline shadow-card text-[11px] sm:text-xs font-semibold text-primary inline-flex items-center justify-center gap-1.5 hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
          >
            {exportingKind === 'excel' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-income" aria-hidden="true" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5 text-income" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{exportingKind === 'excel' ? 'Menyiapkan...' : 'Export Excel'}</span>
          </button>
        </div>
      </div>

      {exportError && (
        <div
          role="alert"
          className="rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
        >
          {exportError}
        </div>
      )}

      {/* Compact Single-Card Multi-Dimensional Filter Strip */}
      <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {PERIOD_PRESETS.map(({ key, label }) => {
            const active = periodPreset === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setPeriodPreset(key)}
                className={`min-h-[32px] sm:min-h-[36px] whitespace-nowrap px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  active
                    ? 'bg-pill border-primary text-primary'
                    : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {periodPreset === 'custom' && (
          <div className="grid grid-cols-2 gap-2">
            <input
              id="filter-start"
              aria-label="Tanggal mulai"
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface-alt border border-hairline text-xs font-mono text-primary focus:outline-none focus:border-primary"
            />
            <input
              id="filter-end"
              aria-label="Tanggal akhir"
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface-alt border border-hairline text-xs font-mono text-primary focus:outline-none focus:border-primary"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedAccountId('all')}
            className={`min-h-[32px] sm:min-h-[36px] px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
              selectedAccountId === 'all'
                ? 'bg-pill border-primary text-primary'
                : 'bg-surface-alt border-hairline text-muted hover:text-primary'
            }`}
          >
            Semua Rekening
          </button>
          {selectableFilterAccounts.map((acc) => {
            const active = selectedAccountId === acc.id;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => setSelectedAccountId(acc.id)}
                className={`min-h-[32px] sm:min-h-[36px] px-2.5 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  active
                    ? 'bg-pill border-primary text-primary'
                    : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                }`}
              >
                {acc.isPocket && <PiggyBank className="w-3 h-3 text-income shrink-0" aria-hidden="true" />}
                <span>{acc.label}</span>
              </button>
            );
          })}
          {selectedMainHasPockets && (
            <button
              type="button"
              role="switch"
              aria-checked={includeChildPockets}
              onClick={() => setIncludeChildPockets((prev) => !prev)}
              className={`min-h-[32px] sm:min-h-[36px] px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                includeChildPockets
                  ? 'bg-income/12 border-income/35 text-income'
                  : 'bg-surface-alt border-hairline text-muted'
              }`}
            >
              Gabung Pocket
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline">
          {SCOPE_OPTIONS.map(({ key, label }) => {
            const active = operationalScope === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setOperationalScope(key)}
                className={`min-h-[34px] px-1.5 sm:px-2 rounded-lg whitespace-nowrap text-[11px] sm:text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  active
                    ? 'bg-surface text-primary border border-hairline shadow-card'
                    : 'text-muted hover:text-primary'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </section>

      {error && (
        <div className="rounded-2xl bg-expense/12 border border-expense/30 p-3 flex items-center justify-between gap-3">
          <p className="text-xs text-expense">{error}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="min-h-[38px] shrink-0 px-3 rounded-xl bg-surface border border-hairline text-xs font-medium text-primary cursor-pointer"
          >
            Coba Lagi
          </button>
        </div>
      )}

      {/* Executive Summary Metrics (2x2 on mobile, 1x4 on desktop) */}
      <section className="space-y-2">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          <div className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-0.5 min-w-0">
            <span className="block text-[11px] sm:text-xs text-income font-medium">Pemasukan</span>
            <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
              {formatIDR(summary.cashflow.totalIncome)}
            </p>
          </div>

          <div className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-0.5 min-w-0">
            <span className="block text-[11px] sm:text-xs text-expense font-medium">Pengeluaran</span>
            <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
              {formatIDR(summary.cashflow.totalExpense)}
            </p>
          </div>

          <div className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-0.5 min-w-0">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <span className="text-[11px] sm:text-xs text-muted font-medium">Arus Kas Bersih</span>
              <span
                className={`text-[9px] sm:text-[10px] font-mono tabular-nums font-semibold px-1.5 py-0.5 rounded-md border ${
                  summary.cashflow.savingsRate >= 20
                    ? 'bg-income/12 border-income/30 text-income'
                    : summary.cashflow.savingsRate < 0
                      ? 'bg-expense/12 border-expense/30 text-expense'
                      : 'bg-pill border-hairline text-muted'
                }`}
              >
                Rasio {summary.cashflow.savingsRate}%
              </span>
            </div>
            <p
              className={`text-sm sm:text-base font-bold font-mono tabular-nums tracking-tight ${
                summary.cashflow.netCashflow > 0
                  ? 'text-income'
                  : summary.cashflow.netCashflow < 0
                    ? 'text-expense'
                    : 'text-primary'
              }`}
            >
              {summary.cashflow.netCashflow > 0 ? '+' : ''}
              {formatIDR(summary.cashflow.netCashflow)}
            </p>
          </div>

          <div className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-0.5 min-w-0">
            <span className="block text-[11px] sm:text-xs text-transfer font-medium">
              Mutasi Transfer
            </span>
            <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
              {formatIDR(summary.cashflow.totalTransfer)}
            </p>
          </div>
        </div>

        {/* Operational vs Non-Operational Expense Side-by-Side 2-Col Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-surface border border-hairline shadow-card p-2.5 sm:p-3 space-y-0.5 min-w-0">
            <span className="block text-[10px] sm:text-[11px] text-muted truncate">
              Pengeluaran Operasional
            </span>
            <span className="block text-xs sm:text-sm font-mono tabular-nums font-bold text-primary tracking-tight">
              {formatIDR(summary.cashflow.operationalExpense)}
            </span>
          </div>
          <div className="rounded-xl bg-surface border border-hairline shadow-card p-2.5 sm:p-3 space-y-0.5 min-w-0">
            <span className="block text-[10px] sm:text-[11px] text-muted truncate">
              Non-Operasional
            </span>
            <span className="block text-xs sm:text-sm font-mono tabular-nums font-bold text-primary tracking-tight">
              {formatIDR(summary.cashflow.nonOperationalExpense)}
            </span>
          </div>
        </div>
      </section>

      {/* Daily Trend Bar Chart (Full Width) */}
      <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-semibold text-primary">Tren Arus Kas Harian</h2>
            <p className="text-[11px] sm:text-xs text-muted">
              Perbandingan pemasukan &amp; pengeluaran harian
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted shrink-0">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-income" aria-hidden="true" />
              Masuk
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-expense" aria-hidden="true" />
              Keluar
            </span>
          </div>
        </div>

        {!hasTrendActivity ? (
          <div className="rounded-xl bg-surface-alt border border-hairline p-6 text-center text-xs text-muted">
            Belum ada aktivitas pemasukan atau pengeluaran pada periode ini.
          </div>
        ) : (
          <div className="min-w-0 w-full h-[224px]">
            <ResponsiveContainer width="100%" height={224} minWidth={0}>
              <BarChart
                data={dailyTrend}
                barGap={4}
                margin={{ top: 8, right: 4, left: 0, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke={chartTheme.grid}
                />
                <XAxis
                  dataKey="label"
                  tick={{ fill: chartTheme.axis, fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={16}
                />
                <YAxis
                  tickFormatter={formatCompactAxisIDR}
                  tick={{ fill: chartTheme.axis, fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  width={60}
                />
                <Tooltip
                  formatter={(value) => formatIDR(Number(value ?? 0))}
                  contentStyle={{
                    backgroundColor: chartTheme.bg,
                    border: `1px solid ${chartTheme.border}`,
                    borderRadius: '12px',
                    fontSize: '12px',
                    color: chartTheme.text,
                  }}
                  itemStyle={{
                    fontFamily: 'JetBrains Mono, monospace',
                  }}
                  labelStyle={{ color: chartTheme.axis, marginBottom: '4px' }}
                />
                <Bar
                  dataKey="income"
                  name="Pemasukan"
                  fill={chartTheme.income}
                  radius={[6, 6, 0, 0]}
                  maxBarSize={28}
                />
                <Bar
                  dataKey="expense"
                  name="Pengeluaran"
                  fill={chartTheme.expense}
                  radius={[6, 6, 0, 0]}
                  maxBarSize={28}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Expense Breakdown Donut Chart & Interactive Category Ranking (Side-by-Side on md+) */}
      <section className="rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-primary">Distribusi Pengeluaran</h2>
            <p className="text-xs text-muted">Ketuk kategori untuk menyaring riwayat</p>
          </div>
          {selectedCategoryId !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedCategoryId('all')}
              className="min-h-[40px] px-3 rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-primary inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Reset</span>
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {summary.expenseByCategory.length === 0 ? (
          <div className="rounded-xl bg-surface-alt border border-hairline p-6 text-center text-xs text-muted">
            Belum ada data pengeluaran pada filter ini.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
            <div className="md:col-span-5 relative min-w-0 w-full h-[224px]">
              <ResponsiveContainer width="100%" height={224} minWidth={0}>
                <PieChart>
                  <Pie
                    data={summary.expenseByCategory}
                    dataKey="amount"
                    nameKey="categoryName"
                    cx="50%"
                    cy="50%"
                    innerRadius={58}
                    outerRadius={84}
                    paddingAngle={2}
                    stroke="none"
                  >
                    {summary.expenseByCategory.map((item, idx) => (
                      <Cell
                        key={item.categoryId}
                        fill={CHART_COLORS[idx % CHART_COLORS.length]}
                        opacity={
                          selectedCategoryId === 'all' || selectedCategoryId === item.categoryId
                            ? 1
                            : 0.35
                        }
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value) => formatIDR(Number(value ?? 0))}
                    contentStyle={{
                      backgroundColor: chartTheme.bg,
                      border: `1px solid ${chartTheme.border}`,
                      borderRadius: '12px',
                      fontSize: '12px',
                      color: chartTheme.text,
                    }}
                    itemStyle={{
                      color: chartTheme.text,
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>

              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-10">
                <span className="text-[10px] text-muted">Total Keluar</span>
                <span className="text-sm font-bold text-primary font-mono tabular-nums truncate max-w-full">
                  {formatIDR(summary.cashflow.totalExpense)}
                </span>
              </div>
            </div>

            <div className="md:col-span-7 space-y-2">
              {summary.expenseByCategory.map((item, idx) => {
                const sliceColor = CHART_COLORS[idx % CHART_COLORS.length];
                const isSelected = selectedCategoryId === item.categoryId;

                return (
                  <button
                    key={item.categoryId}
                    type="button"
                    onClick={() =>
                      setSelectedCategoryId((prev) =>
                        prev === item.categoryId ? 'all' : item.categoryId,
                      )
                    }
                    className={`w-full min-h-[48px] px-3 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      isSelected
                        ? 'bg-pill border-primary'
                        : 'bg-surface-alt border-hairline hover:bg-pill'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                        style={{
                          color: sliceColor,
                          borderColor: `${sliceColor}40`,
                          backgroundColor: `${sliceColor}15`,
                        }}
                      >
                        <CategoryIcon name={item.icon} className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-primary truncate">
                          {item.categoryName}
                        </p>
                        <p className="text-[11px] text-muted font-mono tabular-nums">
                          {item.count} transaksi
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-md bg-surface border border-hairline text-muted">
                        {item.percentage}%
                      </span>
                      <span className="text-xs font-semibold text-primary font-mono tabular-nums">
                        {formatIDR(item.amount)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Bottom 2-Column Breakdown + Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 lg:gap-6 items-start">
        {/* Per-Account & Wallet Flow Breakdown */}
        {summary.accountBreakdown.length > 0 && (
          <section className="lg:col-span-5 rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5">
            <h2 className="text-xs sm:text-sm font-semibold text-primary">
              Ringkasan per Rekening &amp; Wallet
            </h2>

            <div className="space-y-2">
              {summary.accountBreakdown.map((acc) => {
                const netTransfer = acc.transferIn - acc.transferOut;
                return (
                  <div
                    key={acc.accountId}
                    className="rounded-xl bg-surface-alt border border-hairline p-2.5 sm:p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="shrink-0" style={{ color: acc.color }}>
                          {acc.isPocket ? (
                            <PiggyBank className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <AccountTypeIcon type={acc.accountType} className="w-4 h-4" />
                          )}
                        </span>
                        <span className="text-xs font-semibold text-primary truncate">
                          {acc.accountName}
                        </span>
                        {acc.isPocket && (
                          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-pill border border-hairline text-muted">
                            Pocket
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span className="block text-[10px] text-muted">Saldo Saat Ini</span>
                        <span className="text-xs font-bold text-primary font-mono tabular-nums tracking-tight">
                          {formatIDR(acc.currentBalance)}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-hairline text-[10px] sm:text-[11px]">
                      <div className="min-w-0">
                        <span className="block text-muted">Masuk</span>
                        <span className="block font-mono tabular-nums tracking-tight text-income font-medium truncate">
                          +{formatIDR(acc.incomeIn)}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="block text-muted">Keluar</span>
                        <span className="block font-mono tabular-nums tracking-tight text-expense font-medium truncate">
                          -{formatIDR(acc.expenseOut)}
                        </span>
                      </div>
                      <div className="text-right min-w-0">
                        <span className="block text-muted">Transfer Net</span>
                        <span className="block font-mono tabular-nums tracking-tight text-transfer font-medium truncate">
                          {netTransfer > 0 ? '+' : ''}
                          {formatIDR(netTransfer)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Filtered Transaction Ledger */}
        <section
          className={`${
            summary.accountBreakdown.length > 0 ? 'lg:col-span-7' : 'lg:col-span-12'
          } rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5`}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-semibold text-primary">
              Daftar Transaksi ({' '}
              <span className="font-mono tabular-nums">{ledgerTransactions.length}</span> )
            </h2>
            {activeCategoryName && (
              <button
                type="button"
                onClick={() => setSelectedCategoryId('all')}
                className="min-h-[36px] px-2.5 rounded-lg bg-surface-alt border border-hairline text-[11px] text-primary inline-flex items-center gap-1 cursor-pointer"
              >
                <span>{activeCategoryName}</span>
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="relative">
            <Search
              className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari catatan atau kategori..."
              aria-label="Cari catatan atau kategori"
              className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
            />
          </div>

          <TransactionFeed
            transactions={ledgerTransactions}
            accountMap={accountMap}
            categoryMap={categoryMap}
            loading={loading}
            onDeleteTransaction={deleteTransaction}
            emptyTitle="Tidak ada transaksi yang cocok"
            emptyHint="Ubah periode, rekening, atau kata kunci pencarian di atas."
          />
        </section>
      </div>
    </div>
  );
}
