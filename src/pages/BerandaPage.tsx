import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Flame,
  HandCoins,
  Loader2,
  Lock,
  Pencil,
  PiggyBank,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  AccountTypeIcon,
  CategoryIcon,
  ONBOARDING_BANK_PRESETS,
} from '../components/CategoryIcon';
import {
  QuickTransactionModal,
  type QuickTransactionPrefill,
} from '../components/QuickTransactionModal';
import { TransactionFeed } from '../components/TransactionFeed';
import { useAccounts } from '../hooks/useAccounts';
import { useCategories } from '../hooks/useCategories';
import { usePreferences, type ReceivableItem } from '../hooks/usePreferences';
import { useTransactions } from '../hooks/useTransactions';
import {
  SAVINGS_PURPOSE_PRESETS,
  emitDataChanged,
  formatIDR,
  formatThousandInput,
  getCategoryColor,
  getPocketProgress,
  parseIDRInput,
  resolveSavingsPurposeDefaults,
  supabase,
} from '../lib/supabase';
import type { Category, TransactionType } from '../types/database';
import {
  computeMonthlyCashflowComparison,
  computeReportSummary,
  computeSmartPulse,
} from '../utils/reportAggregator';

const monthYearFormatter = new Intl.DateTimeFormat('id-ID', {
  month: 'long',
  year: 'numeric',
});

export function BerandaPage() {
  const navigate = useNavigate();
  const outletContext = useOutletContext<{ openAiCopilot?: () => void } | null>();
  const {
    mainAccounts,
    pockets,
    accountMap,
    totalFreeBalance,
    totalAllocatedBalance,
    totalPhysicalBalance,
    loading: accountsLoading,
    error: accountsError,
    refetch: refetchAccounts,
  } = useAccounts();
  const { categories, expenseCategories } = useCategories();
  const {
    transactions,
    monthlyIncome,
    monthlyExpense,
    monthlyOperationalExpense,
    loading: txLoading,
    error: txError,
    refetch: refetchTransactions,
    deleteTransaction,
  } = useTransactions();
  const {
    monthlyBudget,
    categoryBudgets,
    recurringBills,
    receivables,
    savingsMeta,
    saveMonthlyBudget,
    settleReceivable,
  } = usePreferences();

  const [budgetModalOpen, setBudgetModalOpen] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState('');
  const [settlingItem, setSettlingItem] = useState<ReceivableItem | null>(null);
  const [settleAccountId, setSettleAccountId] = useState('');
  const [settlingBusy, setSettlingBusy] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [quickTxPrefill, setQuickTxPrefill] = useState<QuickTransactionPrefill | null>(null);
  const [feedTypeFilter, setFeedTypeFilter] = useState<'all' | TransactionType>('all');

  useEffect(() => {
    if (!budgetModalOpen && !settlingItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBudgetModalOpen(false);
        setSettlingItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [budgetModalOpen, settlingItem]);

  const categoryMap = useMemo(() => {
    const map: Record<string, Category> = {};
    for (const c of categories) map[c.id] = c;
    return map;
  }, [categories]);

  const filteredFeedTransactions = useMemo(
    () =>
      feedTypeFilter === 'all'
        ? transactions
        : transactions.filter((tx) => tx.type === feedTypeFilter),
    [transactions, feedTypeFilter],
  );

  const recentTransactions = useMemo(
    () => filteredFeedTransactions.slice(0, 25),
    [filteredFeedTransactions],
  );

  const smartPulse = useMemo(
    () => computeSmartPulse(transactions, categories),
    [transactions, categories],
  );

  const monthlyComparison = useMemo(
    () => computeMonthlyCashflowComparison(transactions),
    [transactions],
  );

  const { currentMonthLabel, safeDailyLimit, avgDailyBurn, budgetPct, remainingDaysInMonth, todayDay } =
    useMemo(() => {
      const now = new Date();
      const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      const currentDay = Math.max(1, now.getDate());
      const remainingDays = Math.max(1, daysInMonth - currentDay + 1);
      const remainingBudget = Math.max(0, monthlyBudget - monthlyOperationalExpense);

      return {
        currentMonthLabel: monthYearFormatter.format(now),
        safeDailyLimit: remainingBudget / remainingDays,
        avgDailyBurn: monthlyOperationalExpense / currentDay,
        budgetPct:
          monthlyBudget > 0
            ? Math.min(100, Math.round((monthlyOperationalExpense / monthlyBudget) * 100))
            : 0,
        remainingDaysInMonth: remainingDays,
        todayDay: currentDay,
      };
    }, [monthlyBudget, monthlyOperationalExpense]);

  const currentMonthExpenses = useMemo(() => {
    const now = new Date();
    const startMs = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
    const endMs = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
    return transactions.filter((tx) => {
      if (tx.type !== 'expense') return false;
      const ms = new Date(tx.transaction_date).getTime();
      return ms >= startMs && ms <= endMs;
    });
  }, [transactions]);

  const topExpenseCategories = useMemo(
    () => computeReportSummary(currentMonthExpenses, [], categories).expenseByCategory.slice(0, 4),
    [currentMonthExpenses, categories],
  );

  const activeCategoryCaps = useMemo(() => {
    const entries = Object.entries(categoryBudgets).filter(([, limit]) => limit > 0);
    if (entries.length === 0) return [];

    const spentByCat = new Map<string, number>();
    for (const tx of currentMonthExpenses) {
      if (!tx.category_id) continue;
      spentByCat.set(tx.category_id, (spentByCat.get(tx.category_id) ?? 0) + tx.amount);
    }

    return entries
      .map(([catId, limit]) => {
        const cat = expenseCategories.find((c) => c.id === catId) ?? categoryMap[catId];
        if (!cat) return null;
        const spent = spentByCat.get(catId) ?? 0;
        const pct = Math.min(100, Math.round((spent / limit) * 100));
        const rawPct = Math.round((spent / limit) * 100);
        return { cat, limit, spent, pct, rawPct };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [categoryBudgets, currentMonthExpenses, expenseCategories, categoryMap]);

  const unpaidReceivables = useMemo(
    () => receivables.filter((r) => !r.settled),
    [receivables],
  );

  const sortedBills = useMemo(() => {
    return [...recurringBills]
      .sort((a, b) => a.dueDay - b.dueDay)
      .map((bill) => {
        const lowerName = bill.name.toLowerCase();
        const paidThisMonth = currentMonthExpenses.some(
          (tx) => tx.note?.toLowerCase().includes(lowerName) ?? false,
        );
        const daysUntil = bill.dueDay - todayDay;
        return { bill, paidThisMonth, daysUntil };
      });
  }, [recurringBills, currentMonthExpenses, todayDay]);

  const combinedError = accountsError ?? txError;
  const isRefreshing = accountsLoading || txLoading;

  function openBudgetModal() {
    setBudgetDraft(monthlyBudget > 0 ? formatThousandInput(monthlyBudget) : '');
    setBudgetModalOpen(true);
  }

  function handleSaveBudget(e: FormEvent) {
    e.preventDefault();
    void saveMonthlyBudget(parseIDRInput(budgetDraft));
    setBudgetModalOpen(false);
  }

  function openSettleSheet(item: ReceivableItem) {
    setSettlingItem(item);
    setSettleAccountId(mainAccounts[0]?.id ?? '');
    setSettleError(null);
  }

  async function handleConfirmSettle(e: FormEvent) {
    e.preventDefault();
    if (!settlingItem || !settleAccountId) {
      setSettleError('Pilih rekening penerima pelunasan terlebih dahulu.');
      return;
    }

    setSettlingBusy(true);
    setSettleError(null);

    const { error: rpcError } = await supabase.rpc('record_transaction', {
      p_type: 'income',
      p_amount: settlingItem.amount,
      p_account_id: settleAccountId,
      p_category_id: null,
      p_is_operational: false,
      p_note: `Pelunasan Dana Talangan: ${settlingItem.personName}`,
      p_transaction_date: new Date().toISOString(),
    });

    if (rpcError) {
      setSettlingBusy(false);
      setSettleError(rpcError.message);
      return;
    }

    await settleReceivable(settlingItem.id);
    emitDataChanged();
    setSettlingBusy(false);
    setSettlingItem(null);
  }

  function handleRefresh() {
    void refetchAccounts();
    void refetchTransactions();
  }

  const budgetBarClass =
    budgetPct >= 100 ? 'bg-expense' : budgetPct >= 75 ? 'bg-transfer' : 'bg-income';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 lg:gap-6 items-start">
      {/* Left Column */}
      <div className="lg:col-span-5 space-y-2.5 sm:space-y-4">
        {/* Hero Wealth Card */}
        <section className="rounded-2xl bg-surface bg-gradient-to-br from-emerald-500/12 via-transparent to-slate-500/8 dark:from-emerald-500/10 dark:via-transparent dark:to-zinc-900/40 border border-hairline shadow-card p-3 sm:p-5 space-y-2.5 sm:space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] sm:text-xs font-medium text-muted">
              Total Saldo Gabungan
            </span>
            <Link
              to="/rekening"
              className="min-h-[34px] px-2 inline-flex items-center text-[11px] sm:text-xs font-semibold text-income hover:underline"
            >
              Kelola Rekening
            </Link>
          </div>

          <p className="text-xl sm:text-3xl font-bold tracking-tight text-primary font-mono tabular-nums">
            {formatIDR(totalPhysicalBalance)}
          </p>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-surface-alt/90 border border-hairline px-2.5 py-2 space-y-0.5">
              <span className="block text-[10px] sm:text-[11px] text-muted">Saldo Bebas Pakai</span>
              <span className="block text-xs sm:text-sm font-semibold text-income font-mono tabular-nums tracking-tight">
                {formatIDR(totalFreeBalance)}
              </span>
            </div>
            <div className="rounded-xl bg-surface-alt/90 border border-hairline px-2.5 py-2 space-y-0.5">
              <span className="flex items-center gap-1 text-[10px] sm:text-[11px] text-muted">
                <Lock className="w-3 h-3 text-transfer shrink-0" aria-hidden="true" />
                <span className="truncate">Terkunci / Tabunganku</span>
              </span>
              <span className="block text-xs sm:text-sm font-semibold text-primary font-mono tabular-nums tracking-tight">
                {formatIDR(totalAllocatedBalance)}
              </span>
            </div>
          </div>

          {mainAccounts.length > 0 ? (
            <div
              className={`grid gap-1.5 sm:gap-2 ${
                mainAccounts.length === 1
                  ? 'grid-cols-1'
                  : mainAccounts.length === 2
                    ? 'grid-cols-2'
                    : mainAccounts.length === 3
                      ? 'grid-cols-3'
                      : 'grid-cols-2 sm:grid-cols-3'
              }`}
            >
              {mainAccounts.map((acc) => {
                const accent = acc.color ?? '#10B981';
                return (
                  <Link
                    key={acc.id}
                    to="/rekening"
                    className="min-h-[42px] min-w-0 rounded-xl bg-surface-alt border border-hairline p-2 sm:p-2.5 space-y-1 hover:bg-pill transition-all duration-150 active:scale-[0.97]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="shrink-0" style={{ color: accent }}>
                        <AccountTypeIcon type={acc.type} className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                      </span>
                      <span className="text-[11px] font-medium text-primary truncate">
                        {acc.name}
                      </span>
                    </div>
                    <p className="text-[10.5px] sm:text-xs font-semibold text-secondary font-mono tabular-nums tracking-tight truncate">
                      {formatIDR(acc.freeBalance)}
                    </p>
                  </Link>
                );
              })}
            </div>
          ) : !accountsLoading ? (
            <div className="rounded-xl bg-surface-alt border border-dashed border-hairline p-3 space-y-2">
              <p className="text-xs font-semibold text-primary">
                Mulai Cepat: Pilih Rekening Utama
              </p>
              <div className="flex flex-wrap gap-1.5">
                {ONBOARDING_BANK_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => navigate('/rekening', { state: { presetBank: preset } })}
                    className="min-h-[36px] px-2.5 rounded-xl bg-surface border border-hairline text-[11px] font-medium text-primary inline-flex items-center gap-1.5 hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: preset.color }}
                      aria-hidden="true"
                    />
                    <span>{preset.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </section>

        {/* Smart Pulse Insight Banner (1-tap open Asisten AI) */}
        <button
          type="button"
          onClick={() => outletContext?.openAiCopilot?.()}
          aria-label="Smart Pulse — Buka Asisten AI"
          className={`w-full text-left rounded-2xl border px-3 py-2.5 flex items-center justify-between gap-2 shadow-card transition-all duration-150 active:scale-[0.99] hover:opacity-95 cursor-pointer ${
            smartPulse.tone === 'positive'
              ? 'bg-income/10 border-income/30 text-income'
              : smartPulse.tone === 'warning'
                ? 'bg-transfer/10 border-transfer/30 text-transfer'
                : 'bg-surface border-hairline text-secondary'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {smartPulse.tone === 'positive' ? (
              <TrendingDown className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : smartPulse.tone === 'warning' ? (
              <TrendingUp className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Sparkles className="w-4 h-4 shrink-0 text-income" aria-hidden="true" />
            )}
            <p className="text-[11px] sm:text-xs font-medium leading-snug">{smartPulse.text}</p>
          </div>
          <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-income/12 border border-income/30 text-[10px] sm:text-[11px] font-semibold text-income">
            <Sparkles className="w-3 h-3" aria-hidden="true" />
            <span>Tanya AI</span>
          </span>
        </button>

        {/* Safe-to-Spend & Burn-Rate Card */}
        <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2">
          {monthlyBudget > 0 ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-muted">
                    <ShieldCheck className="w-3.5 h-3.5 text-income" aria-hidden="true" />
                    <span>Batas Aman Harian</span>
                  </div>
                  <p className="text-lg sm:text-xl font-bold text-primary font-mono tabular-nums">
                    {formatIDR(Math.round(safeDailyLimit))}
                    <span className="text-[11px] sm:text-xs font-normal text-muted"> / hari</span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={openBudgetModal}
                  aria-label="Ubah target anggaran bulanan"
                  className="min-h-[36px] min-w-[36px] -mr-1 -mt-1 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-1">
                <div className="h-1.5 w-full rounded-full bg-pill overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${budgetBarClass}`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[10px] sm:text-[11px] text-muted font-mono tabular-nums">
                  <span>
                    Terpakai {formatIDR(monthlyOperationalExpense)} / {formatIDR(monthlyBudget)}
                  </span>
                  <span className="shrink-0">{remainingDaysInMonth} hari tersisa</span>
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2.5">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-muted">
                  <Flame className="w-3.5 h-3.5 text-transfer" aria-hidden="true" />
                  <span>Rata-Rata Pengeluaran Harian</span>
                </div>
                <p className="text-base sm:text-lg font-bold text-primary font-mono tabular-nums">
                  {formatIDR(Math.round(avgDailyBurn))}
                  <span className="text-[11px] sm:text-xs font-normal text-muted"> / hari</span>
                </p>
              </div>

              <button
                type="button"
                onClick={openBudgetModal}
                className="min-h-[36px] shrink-0 px-2.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-medium text-income hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                Atur Batas
              </button>
            </div>
          )}
        </section>

        {/* Dana Talangan Aktif (Unpaid Receivables) */}
        {unpaidReceivables.length > 0 && (
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <HandCoins className="w-4 h-4 text-transfer" aria-hidden="true" />
                <h2 className="text-xs font-semibold text-primary">Dana Talangan Aktif</h2>
              </div>
              <span className="text-[11px] font-mono tabular-nums text-transfer font-semibold">
                {formatIDR(unpaidReceivables.reduce((s, r) => s + r.amount, 0))}
              </span>
            </div>

            <div className="space-y-2">
              {unpaidReceivables.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl bg-surface-alt border border-hairline px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-primary truncate">{item.personName}</p>
                    <p className="text-[11px] text-muted font-mono tabular-nums truncate">
                      {formatIDR(item.amount)}
                      {item.note ? ` • ${item.note}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openSettleSheet(item)}
                    className="min-h-[44px] shrink-0 px-3 rounded-xl bg-income/12 border border-income/30 text-income text-[11px] font-semibold hover:bg-income/20 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    Tandai Lunas
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Pengingat Tagihan & Langganan Bulan Ini */}
        {sortedBills.length > 0 && (
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-income" aria-hidden="true" />
                <h2 className="text-xs font-semibold text-primary">Tagihan &amp; Langganan Rutin</h2>
              </div>
              <Link to="/akun" className="text-[11px] font-medium text-income hover:underline">
                Kelola
              </Link>
            </div>

            <div className="space-y-2">
              {sortedBills.map(({ bill, paidThisMonth, daysUntil }) => (
                <div
                  key={bill.id}
                  className="rounded-xl bg-surface-alt border border-hairline px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-primary truncate">{bill.name}</p>
                      {paidThisMonth ? (
                        <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-income/12 text-income">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          Lunas
                        </span>
                      ) : daysUntil <= 0 ? (
                        <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-expense/12 text-expense">
                          Jatuh Tempo
                        </span>
                      ) : daysUntil <= 3 ? (
                        <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-transfer/12 text-transfer">
                          {daysUntil} hari lagi
                        </span>
                      ) : (
                        <span className="shrink-0 text-[10px] font-mono text-muted">
                          Tgl {bill.dueDay}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted font-mono tabular-nums truncate">
                      {formatIDR(bill.amount)}
                      {bill.accountId && accountMap[bill.accountId]
                        ? ` • ${accountMap[bill.accountId].name}`
                        : ''}
                    </p>
                  </div>

                  {!paidThisMonth && (
                    <button
                      type="button"
                      onClick={() =>
                        setQuickTxPrefill({
                          type: 'expense',
                          amount: bill.amount,
                          accountId: bill.accountId || mainAccounts[0]?.id,
                          categoryId: bill.categoryId,
                          note: bill.name,
                          isOperational: true,
                        })
                      }
                      className="min-h-[44px] shrink-0 px-3 rounded-xl bg-surface border border-hairline text-primary text-[11px] font-semibold hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                    >
                      Bayar
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Per-Category Budget Caps */}
        {activeCategoryCaps.length > 0 && (
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-primary">Batas Anggaran Kategori</h2>
              <Link to="/akun" className="text-[11px] font-medium text-income hover:underline">
                Atur
              </Link>
            </div>

            <div className="space-y-2.5">
              {activeCategoryCaps.map(({ cat, limit, spent, pct, rawPct }) => {
                const barClass =
                  rawPct >= 100 ? 'bg-expense' : rawPct >= 80 ? 'bg-transfer' : 'bg-income';
                const pctTextClass =
                  rawPct >= 100
                    ? 'text-expense'
                    : rawPct >= 80
                      ? 'text-transfer'
                      : 'text-income';

                return (
                  <div key={cat.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-primary truncate">
                        <CategoryIcon name={cat.icon} className="w-3.5 h-3.5 text-muted shrink-0" />
                        <span className="truncate">{cat.name}</span>
                      </span>
                      <span className="shrink-0 font-mono tabular-nums text-[11px] text-muted">
                        <span className={`font-semibold ${pctTextClass}`}>{formatIDR(spent)}</span> /{' '}
                        {formatIDR(limit)} ({rawPct}%)
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-pill overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${barClass}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Monthly Cashflow Card (2-Column Side-by-Side Mobile Grid, Unclipped Tabular Figures) */}
        <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[11px] sm:text-xs font-semibold text-muted">Arus Kas Bulan Ini</h2>
            <span className="text-[10px] sm:text-[11px] font-medium text-muted capitalize">
              {currentMonthLabel}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl bg-surface-alt border border-hairline p-2.5 sm:p-3 space-y-1 min-w-0">
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1 text-[11px] sm:text-xs text-income min-w-0">
                  <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Pemasukan</span>
                </div>
                {monthlyComparison.incomeMomPct !== null && (
                  <span
                    className={`shrink-0 text-[9px] sm:text-[10px] font-mono tabular-nums font-semibold px-1 py-0.5 rounded ${
                      monthlyComparison.incomeMomPct >= 0
                        ? 'bg-income/12 text-income'
                        : 'bg-expense/12 text-expense'
                    }`}
                  >
                    {monthlyComparison.incomeMomPct > 0 ? '+' : ''}
                    {monthlyComparison.incomeMomPct}%
                  </span>
                )}
              </div>
              <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
                {formatIDR(monthlyIncome)}
              </p>
            </div>

            <div className="rounded-xl bg-surface-alt border border-hairline p-2.5 sm:p-3 space-y-1.5 min-w-0">
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1 text-[11px] sm:text-xs text-expense min-w-0">
                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Pengeluaran</span>
                </div>
                {monthlyComparison.expenseMomPct !== null && (
                  <span
                    className={`shrink-0 text-[9px] sm:text-[10px] font-mono tabular-nums font-semibold px-1 py-0.5 rounded ${
                      monthlyComparison.expenseMomPct <= 0
                        ? 'bg-income/12 text-income'
                        : 'bg-expense/12 text-expense'
                    }`}
                  >
                    {monthlyComparison.expenseMomPct > 0 ? '+' : ''}
                    {monthlyComparison.expenseMomPct}%
                  </span>
                )}
              </div>
              <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
                {formatIDR(monthlyExpense)}
              </p>
              <div className="pt-1 border-t border-hairline space-y-0.5 text-[10px] sm:text-[11px]">
                <p className="flex items-center justify-between gap-1 leading-tight">
                  <span className="text-muted">Op:</span>
                  <span className="font-mono tabular-nums tracking-tight font-medium text-secondary">
                    {formatIDR(monthlyOperationalExpense)}
                  </span>
                </p>
                <p className="flex items-center justify-between gap-1 leading-tight">
                  <span className="text-muted">Non-Op:</span>
                  <span className="font-mono tabular-nums tracking-tight font-medium text-secondary">
                    {formatIDR(Math.max(0, monthlyExpense - monthlyOperationalExpense))}
                  </span>
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Highlight Card 1: Tabunganku & Penempatan */}
        <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-semibold text-primary">Tabunganku &amp; Penempatan</h2>
              <p className="text-[11px] text-muted">
                Total Tabunganku:{' '}
                <span className="font-mono tabular-nums font-semibold text-primary">
                  {formatIDR(totalAllocatedBalance)}
                </span>
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {mainAccounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => navigate('/rekening', { state: { openNewSavings: true } })}
                  className="min-h-[34px] px-2.5 rounded-lg bg-income/12 border border-income/30 text-[11px] font-semibold text-income inline-flex items-center gap-1 hover:bg-income/20 transition-all cursor-pointer"
                >
                  <Plus className="w-3 h-3" aria-hidden="true" />
                  <span>Buat</span>
                </button>
              )}
              <Link
                to="/rekening"
                className="min-h-[34px] px-2 inline-flex items-center text-[11px] font-medium text-muted hover:text-primary"
              >
                Kelola
              </Link>
            </div>
          </div>

          {pockets.length > 0 ? (
            <div className="space-y-2">
              {pockets.map((pocket) => {
                const meta = savingsMeta[pocket.id];
                const defaults = resolveSavingsPurposeDefaults(meta?.purposeLabel || pocket.name);
                const pocketColor = pocket.color ?? defaults.color;
                const iconName = meta?.icon || pocket.icon || defaults.icon || 'piggy-bank';
                const purposeLabel =
                  meta?.purposeLabel ||
                  (pocket.pocket_type === 'routine' ? 'Alokasi Rutin' : defaults.purposeLabel);
                const parentName = pocket.parent_account_id
                  ? accountMap[pocket.parent_account_id]?.name
                  : undefined;
                const target = Number(pocket.target_amount) || 0;
                const { percent } = getPocketProgress(pocket.balance, target);

                return (
                  <div
                    key={pocket.id}
                    className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                          style={{
                            color: pocketColor,
                            borderColor: `${pocketColor}40`,
                            backgroundColor: `${pocketColor}14`,
                          }}
                        >
                          <CategoryIcon name={iconName} className="w-4 h-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="text-xs font-semibold text-primary truncate">
                              {pocket.name}
                            </p>
                            <span
                              className="text-[9px] font-semibold px-1.5 py-0.5 rounded border"
                              style={{
                                color: pocketColor,
                                borderColor: `${pocketColor}35`,
                                backgroundColor: `${pocketColor}12`,
                              }}
                            >
                              {purposeLabel}
                            </span>
                          </div>
                          {parentName && (
                            <p className="text-[10px] text-muted truncate">
                              Disimpan di {parentName}
                            </p>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setQuickTxPrefill({
                            type: 'transfer',
                            accountId: pocket.parent_account_id ?? undefined,
                            toAccountId: pocket.id,
                            note: `Setor ke ${pocket.name}`,
                            isOperational: false,
                          })
                        }
                        className="min-h-[34px] shrink-0 px-2.5 rounded-lg bg-income/12 border border-income/30 text-[11px] font-semibold text-income hover:bg-income/20 transition-all active:scale-[0.97] cursor-pointer"
                      >
                        + Setor
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                      <span className="font-semibold text-primary">{formatIDR(pocket.balance)}</span>
                      {target > 0 ? (
                        <span className="text-muted">
                          Target {formatIDR(target)} ({percent}%)
                        </span>
                      ) : (
                        <span className="text-[10px] font-sans text-muted">Bebas Target</span>
                      )}
                    </div>

                    {target > 0 && (
                      <div className="h-1.5 w-full rounded-full bg-pill overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${percent}%`, backgroundColor: pocketColor }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl bg-surface-alt border border-dashed border-hairline p-3.5 space-y-2.5">
              <div className="flex items-center gap-2">
                <PiggyBank className="w-4 h-4 text-income shrink-0" aria-hidden="true" />
                <p className="text-xs font-semibold text-primary">Mulai Pisahkan Tabunganku</p>
              </div>
              <p className="text-[11px] text-muted leading-snug">
                Buat wadah tabungan terpisah di bank atau e-wallet Anda tanpa tercampur uang jajan.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SAVINGS_PURPOSE_PRESETS.filter((p) =>
                  ['darurat', 'nikah', 'barang'].includes(p.key),
                ).map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() =>
                      navigate(mainAccounts.length > 0 ? '/rekening' : '/rekening', {
                        state:
                          mainAccounts.length > 0
                            ? { presetSavingsKey: preset.key }
                            : undefined,
                      })
                    }
                    className="min-h-[36px] px-2.5 rounded-lg bg-surface border border-hairline text-[11px] font-medium text-primary inline-flex items-center gap-1.5 hover:bg-pill transition-all cursor-pointer"
                  >
                    <span style={{ color: preset.color }}>
                      <CategoryIcon name={preset.icon} className="w-3.5 h-3.5" />
                    </span>
                    <span>{preset.shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Highlight Card 2: Pos Pengeluaran & Aktivitas Utama */}
        <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-primary">
              Pos Pengeluaran &amp; Aktivitas Utama
            </h2>
            <Link to="/laporan" className="text-[11px] font-medium text-income hover:underline">
              Lihat Laporan
            </Link>
          </div>

          {topExpenseCategories.length === 0 ? (
            <p className="text-xs text-muted py-1">
              Belum ada pengeluaran tercatat pada bulan ini.
            </p>
          ) : (
            <div className="space-y-1.5 sm:space-y-2">
              {topExpenseCategories.map((item) => {
                const catColor = getCategoryColor(item.categoryName);
                return (
                  <button
                    key={item.categoryId}
                    type="button"
                    onClick={() =>
                      navigate(`/laporan?categoryId=${encodeURIComponent(item.categoryId)}`)
                    }
                    className="w-full rounded-xl bg-surface-alt border border-hairline p-2 sm:p-2.5 space-y-1.5 text-left hover:bg-pill transition-all duration-150 active:scale-[0.98] cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span
                          className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg border flex items-center justify-center shrink-0"
                          style={{
                            color: catColor,
                            borderColor: `${catColor}40`,
                            backgroundColor: `${catColor}14`,
                          }}
                        >
                          <CategoryIcon name={item.icon} className="w-3.5 h-3.5" />
                        </span>
                        <span className="text-xs font-medium text-primary truncate">
                          {item.categoryName}
                        </span>
                      </span>

                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-surface border border-hairline text-muted">
                          {item.percentage}%
                        </span>
                        <span className="text-xs font-semibold font-mono tabular-nums text-primary">
                          {formatIDR(item.amount)}
                        </span>
                      </span>
                    </div>

                    <div className="h-1 w-full rounded-full bg-pill overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${item.percentage}%`, backgroundColor: catColor }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Right Column: Recent Transactions Feed */}
      <section className="lg:col-span-7 rounded-2xl bg-surface border border-hairline shadow-card p-3 sm:p-4 space-y-2.5 sm:space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs sm:text-sm font-semibold text-primary">Transaksi Terbaru</h2>
            <p className="text-[11px] sm:text-xs text-muted">
              Ketuk transaksi untuk detail, edit, atau hapus
            </p>
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            aria-label="Muat ulang data beranda"
            className="min-h-[38px] min-w-[38px] sm:min-h-[44px] sm:min-w-[44px] rounded-xl bg-surface-alt border border-hairline flex items-center justify-center text-muted hover:text-primary hover:bg-pill transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <div
          role="group"
          aria-label="Filter tipe transaksi terbaru"
          className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline"
        >
          {(
            [
              { key: 'all', label: 'Semua' },
              { key: 'expense', label: 'Keluar' },
              { key: 'income', label: 'Masuk' },
              { key: 'transfer', label: 'Transfer' },
            ] as const
          ).map(({ key, label }) => {
            const active = feedTypeFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setFeedTypeFilter(key)}
                className={`min-h-[34px] px-1.5 rounded-lg text-[11px] sm:text-xs font-medium whitespace-nowrap transition-all duration-150 active:scale-[0.97] cursor-pointer ${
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

        {combinedError && (
          <div className="rounded-xl bg-expense/12 border border-expense/30 p-3 flex items-center justify-between gap-3">
            <p className="text-xs text-expense">{combinedError}</p>
            <button
              type="button"
              onClick={handleRefresh}
              className="min-h-[44px] shrink-0 px-3 rounded-lg bg-surface border border-hairline text-xs font-medium text-primary transition-all duration-150 active:scale-[0.97] cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        )}

        <TransactionFeed
          transactions={recentTransactions}
          accountMap={accountMap}
          categoryMap={categoryMap}
          loading={txLoading}
          onDeleteTransaction={deleteTransaction}
          emptyTitle={
            feedTypeFilter === 'all'
              ? 'Belum ada transaksi tercatat'
              : 'Tidak ada transaksi pada filter ini'
          }
          emptyHint={
            feedTypeFilter === 'all'
              ? 'Ketuk tombol + untuk mencatat pengeluaran, pemasukan, atau transfer.'
              : 'Pilih tab "Semua" atau catat transaksi baru terlebih dahulu.'
          }
        />

        {filteredFeedTransactions.length > 25 && (
          <Link
            to="/laporan"
            className="w-full min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-muted hover:text-primary flex items-center justify-center transition-all duration-150 active:scale-[0.97]"
          >
            Lihat Semua di Laporan
          </Link>
        )}
      </section>

      {/* Quick Monthly Operational Budget Modal */}
      {budgetModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="budget-modal-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setBudgetModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="budget-modal-title" className="text-base font-semibold text-primary">
                  Batas Anggaran Operasional
                </h2>
                <p className="text-xs text-muted">Target pengeluaran harian bulan ini</p>
              </div>
              <button
                type="button"
                onClick={() => setBudgetModalOpen(false)}
                aria-label="Tutup pengaturan batas bulanan"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveBudget} className="space-y-4">
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono text-muted">
                  Rp
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  value={budgetDraft}
                  onChange={(e) => {
                    const parsed = parseIDRInput(e.target.value);
                    setBudgetDraft(parsed > 0 ? formatThousandInput(parsed) : '');
                  }}
                  placeholder="Misal: 3.000.000"
                  aria-label="Target Anggaran Operasional Bulanan"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-base font-bold font-mono tabular-nums text-primary focus:outline-none focus:border-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void saveMonthlyBudget(0);
                    setBudgetModalOpen(false);
                  }}
                  className="min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-muted hover:text-primary transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  Nonaktifkan
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-xl bg-primary text-app text-xs font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  Simpan Batas
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Settle Receivable (Dana Talangan Lunas) Modal */}
      {settlingItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="settle-modal-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setSettlingItem(null)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="settle-modal-title" className="text-base font-semibold text-primary">
                  Tandai Dana Talangan Lunas
                </h2>
                <p className="text-xs text-muted">
                  {settlingItem.personName} • {formatIDR(settlingItem.amount)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSettlingItem(null)}
                aria-label="Tutup pelunasan piutang"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {settleError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{settleError}</span>
              </div>
            )}

            <form onSubmit={handleConfirmSettle} className="space-y-4">
              <div className="space-y-2">
                <span className="block text-xs font-medium text-muted">
                  Pilih Rekening Penerima Pengembalian
                </span>
                <div className="flex flex-wrap gap-2">
                  {mainAccounts.map((acc) => {
                    const selected = settleAccountId === acc.id;
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => setSettleAccountId(acc.id)}
                        className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                          selected
                            ? 'bg-pill border-primary text-primary'
                            : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                        }`}
                      >
                        {acc.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                disabled={settlingBusy || !settleAccountId}
                className="w-full min-h-[48px] rounded-xl bg-income text-white dark:text-[#09090B] text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {settlingBusy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                <span>Catat Pelunasan ({formatIDR(settlingItem.amount)})</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {quickTxPrefill && (
        <QuickTransactionModal
          open={Boolean(quickTxPrefill)}
          prefill={quickTxPrefill}
          onClose={() => setQuickTxPrefill(null)}
        />
      )}
    </div>
  );
}
