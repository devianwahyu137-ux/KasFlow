import { formatIDR, getLocalDateKey } from '../lib/supabase.ts';
import type { Account, AccountType, Category, Transaction } from '../types/database.ts';

export type OperationalScope = 'all' | 'operational' | 'non_operational';

export const UNCATEGORIZED_ID = '__uncategorized__';
export const RECONCILE_CATEGORY_ID = '__reconcile__';

export function isBalanceAdjustmentTx(
  tx: Pick<Transaction, 'category_id' | 'note'>,
): boolean {
  return tx.category_id === null && tx.note?.trim() === 'Penyesuaian Saldo';
}

export interface TransactionFilters {
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  accountId?: string;
  includeChildPockets?: boolean;
  operationalScope?: OperationalScope;
  categoryId?: string;
  searchQuery?: string;
}

export interface CategoryBreakdownItem {
  categoryId: string;
  categoryName: string;
  icon: string;
  amount: number;
  count: number;
  percentage: number;
}

export interface AccountFlowBreakdown {
  accountId: string;
  accountName: string;
  accountType: AccountType;
  isPocket: boolean;
  parentAccountId: string | null;
  color: string;
  incomeIn: number;
  expenseOut: number;
  transferIn: number;
  transferOut: number;
  netPeriodChange: number;
  currentBalance: number;
}

export interface ReportSummary {
  cashflow: {
    totalIncome: number;
    totalExpense: number;
    operationalIncome: number;
    nonOperationalIncome: number;
    operationalExpense: number;
    nonOperationalExpense: number;
    netCashflow: number;
    totalTransfer: number;
    savingsRate: number;
  };
  expenseByCategory: CategoryBreakdownItem[];
  incomeByCategory: CategoryBreakdownItem[];
  accountBreakdown: AccountFlowBreakdown[];
}

function parseBoundaryMs(input: Date | string | null | undefined, endOfDay: boolean): number | null {
  if (!input) return null;
  if (typeof input === 'string') {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
    if (dateOnly) {
      const y = Number(dateOnly[1]);
      const m = Number(dateOnly[2]) - 1;
      const d = Number(dateOnly[3]);
      return new Date(
        y,
        m,
        d,
        endOfDay ? 23 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 999 : 0,
      ).getTime();
    }
    const ms = new Date(input).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = input.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function filterTransactions(
  transactions: Transaction[],
  filters: TransactionFilters,
  allAccounts: Account[] = [],
  allCategories: Category[] = [],
): Transaction[] {
  const startMs = parseBoundaryMs(filters.startDate, false);
  const endMs = parseBoundaryMs(filters.endDate, true);

  let targetAccountIds: Set<string> | null = null;
  if (filters.accountId && filters.accountId !== 'all') {
    targetAccountIds = new Set([filters.accountId]);
    if (filters.includeChildPockets !== false) {
      for (const acc of allAccounts) {
        if (acc.parent_account_id === filters.accountId) {
          targetAccountIds.add(acc.id);
        }
      }
    }
  }

  const query = filters.searchQuery?.trim().toLowerCase() ?? '';
  const accountNameById = new Map<string, string>();
  const categoryNameById = new Map<string, string>();

  if (query) {
    for (const acc of allAccounts) accountNameById.set(acc.id, acc.name.toLowerCase());
    for (const cat of allCategories) categoryNameById.set(cat.id, cat.name.toLowerCase());
  }

  return transactions.filter((tx) => {
    if (startMs !== null || endMs !== null) {
      const txMs = new Date(tx.transaction_date).getTime();
      if (!Number.isFinite(txMs)) return false;
      if (startMs !== null && txMs < startMs) return false;
      if (endMs !== null && txMs > endMs) return false;
    }

    if (targetAccountIds) {
      const matchesFrom = targetAccountIds.has(tx.account_id);
      const matchesTo = tx.to_account_id !== null && targetAccountIds.has(tx.to_account_id);
      if (!matchesFrom && !matchesTo) return false;
    }

    if (filters.operationalScope === 'operational' && !tx.is_operational) return false;
    if (filters.operationalScope === 'non_operational' && tx.is_operational) return false;

    if (filters.categoryId && filters.categoryId !== 'all') {
      if (filters.categoryId === RECONCILE_CATEGORY_ID) {
        if (!isBalanceAdjustmentTx(tx)) return false;
      } else if (filters.categoryId === UNCATEGORIZED_ID) {
        if (tx.category_id !== null || isBalanceAdjustmentTx(tx)) return false;
      } else if (tx.category_id !== filters.categoryId) {
        return false;
      }
    }

    if (query) {
      const noteMatch = tx.note?.toLowerCase().includes(query) ?? false;
      const catMatch = tx.category_id
        ? (categoryNameById.get(tx.category_id)?.includes(query) ?? false)
        : false;
      const fromMatch = accountNameById.get(tx.account_id)?.includes(query) ?? false;
      const toMatch = tx.to_account_id
        ? (accountNameById.get(tx.to_account_id)?.includes(query) ?? false)
        : false;
      if (!noteMatch && !catMatch && !fromMatch && !toMatch) return false;
    }

    return true;
  });
}

function buildCategoryBreakdown(
  rows: Transaction[],
  total: number,
  categoryMap: Map<string, Category>,
): CategoryBreakdownItem[] {
  const buckets = new Map<string, { amount: number; count: number }>();

  for (const tx of rows) {
    const key = tx.category_id ?? (isBalanceAdjustmentTx(tx) ? RECONCILE_CATEGORY_ID : UNCATEGORIZED_ID);
    const prev = buckets.get(key) ?? { amount: 0, count: 0 };
    buckets.set(key, { amount: prev.amount + tx.amount, count: prev.count + 1 });
  }

  return Array.from(buckets.entries())
    .map(([key, stats]) => {
      if (key === RECONCILE_CATEGORY_ID) {
        return {
          categoryId: RECONCILE_CATEGORY_ID,
          categoryName: 'Penyesuaian Saldo',
          icon: 'tag',
          amount: stats.amount,
          count: stats.count,
          percentage: total > 0 ? Math.round((stats.amount / total) * 1000) / 10 : 0,
        };
      }
      const cat = key === UNCATEGORIZED_ID ? undefined : categoryMap.get(key);
      return {
        categoryId: key,
        categoryName: cat?.name ?? 'Tanpa Kategori',
        icon: cat?.icon ?? 'tag',
        amount: stats.amount,
        count: stats.count,
        percentage: total > 0 ? Math.round((stats.amount / total) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.amount - a.amount);
}

export function computeReportSummary(
  filteredTransactions: Transaction[],
  allAccounts: Account[],
  allCategories: Category[],
): ReportSummary {
  const categoryMap = new Map<string, Category>();
  for (const cat of allCategories) categoryMap.set(cat.id, cat);

  let totalIncome = 0;
  let totalExpense = 0;
  let operationalIncome = 0;
  let nonOperationalIncome = 0;
  let operationalExpense = 0;
  let nonOperationalExpense = 0;
  let totalTransfer = 0;
  const incomeRows: Transaction[] = [];
  const expenseRows: Transaction[] = [];

  const flowMap = new Map<
    string,
    { incomeIn: number; expenseOut: number; transferIn: number; transferOut: number }
  >();
  const ensureFlow = (id: string) => {
    let entry = flowMap.get(id);
    if (!entry) {
      entry = { incomeIn: 0, expenseOut: 0, transferIn: 0, transferOut: 0 };
      flowMap.set(id, entry);
    }
    return entry;
  };

  for (const tx of filteredTransactions) {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'income') {
      totalIncome += amt;
      if (tx.is_operational) operationalIncome += amt;
      else nonOperationalIncome += amt;
      incomeRows.push(tx);
      ensureFlow(tx.account_id).incomeIn += amt;
    } else if (tx.type === 'expense') {
      totalExpense += amt;
      if (tx.is_operational) operationalExpense += amt;
      else nonOperationalExpense += amt;
      expenseRows.push(tx);
      ensureFlow(tx.account_id).expenseOut += amt;
    } else if (tx.type === 'transfer') {
      totalTransfer += amt;
      ensureFlow(tx.account_id).transferOut += amt;
      if (tx.to_account_id) {
        ensureFlow(tx.to_account_id).transferIn += amt;
      }
    }
  }

  const activeAccounts = allAccounts.filter((a) => !a.is_archived);
  const mainAccounts = activeAccounts.filter((a) => a.parent_account_id === null);
  const pocketsByParent = new Map<string, Account[]>();
  for (const acc of activeAccounts) {
    if (!acc.parent_account_id) continue;
    const list = pocketsByParent.get(acc.parent_account_id) ?? [];
    list.push(acc);
    pocketsByParent.set(acc.parent_account_id, list);
  }

  const orderedActive: Account[] = [];
  for (const main of mainAccounts) {
    orderedActive.push(main);
    for (const pocket of pocketsByParent.get(main.id) ?? []) {
      orderedActive.push(pocket);
    }
  }

  const accountBreakdown: AccountFlowBreakdown[] = orderedActive.map((acc) => {
    const flow = flowMap.get(acc.id) ?? {
      incomeIn: 0,
      expenseOut: 0,
      transferIn: 0,
      transferOut: 0,
    };
    return {
      accountId: acc.id,
      accountName: acc.name,
      accountType: acc.type,
      isPocket: acc.parent_account_id !== null,
      parentAccountId: acc.parent_account_id,
      color: acc.color ?? '#10B981',
      incomeIn: flow.incomeIn,
      expenseOut: flow.expenseOut,
      transferIn: flow.transferIn,
      transferOut: flow.transferOut,
      netPeriodChange: flow.incomeIn + flow.transferIn - (flow.expenseOut + flow.transferOut),
      currentBalance: Number(acc.balance) || 0,
    };
  });

  const netCashflow = totalIncome - totalExpense;
  const savingsRate = totalIncome > 0 ? Math.round((netCashflow / totalIncome) * 100) : 0;

  return {
    cashflow: {
      totalIncome,
      totalExpense,
      operationalIncome,
      nonOperationalIncome,
      operationalExpense,
      nonOperationalExpense,
      netCashflow,
      totalTransfer,
      savingsRate,
    },
    expenseByCategory: buildCategoryBreakdown(expenseRows, totalExpense, categoryMap),
    incomeByCategory: buildCategoryBreakdown(incomeRows, totalIncome, categoryMap),
    accountBreakdown,
  };
}

export interface MonthlyCashflowComparison {
  incomeMomPct: number | null;
  expenseMomPct: number | null;
  hasPrevMonthData: boolean;
}

export function computeMonthlyCashflowComparison(
  transactions: Transaction[],
  now = new Date(),
): MonthlyCashflowComparison {
  const currStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
  const currEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
  const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0).getTime();
  const prevEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999).getTime();

  let currIncome = 0;
  let currExpense = 0;
  let prevIncome = 0;
  let prevExpense = 0;
  let hasPrevMonthData = false;

  for (const tx of transactions) {
    if (tx.type === 'transfer') continue;
    const ms = new Date(tx.transaction_date).getTime();
    if (!Number.isFinite(ms)) continue;
    const amt = Number(tx.amount) || 0;

    if (ms >= currStart && ms <= currEnd) {
      if (tx.type === 'income') currIncome += amt;
      else if (tx.type === 'expense') currExpense += amt;
    } else if (ms >= prevStart && ms <= prevEnd) {
      hasPrevMonthData = true;
      if (tx.type === 'income') prevIncome += amt;
      else if (tx.type === 'expense') prevExpense += amt;
    }
  }

  return {
    incomeMomPct:
      hasPrevMonthData && prevIncome > 0
        ? Math.round(((currIncome - prevIncome) / prevIncome) * 100)
        : null,
    expenseMomPct:
      hasPrevMonthData && prevExpense > 0
        ? Math.round(((currExpense - prevExpense) / prevExpense) * 100)
        : null,
    hasPrevMonthData,
  };
}

export interface SmartPulseInsight {
  text: string;
  tone: 'positive' | 'warning' | 'neutral';
}

export function computeSmartPulse(
  transactions: Transaction[],
  categories: Category[],
  now = new Date(),
): SmartPulseInsight {
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
  const endOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();

  const currStart = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  const currEnd = endOfDay(now);
  const prevStart = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13));
  const prevEnd = endOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7));

  let currWeekOp = 0;
  let prevWeekOp = 0;
  let hasPriorWeekHistory = false;

  for (const tx of transactions) {
    const ms = new Date(tx.transaction_date).getTime();
    if (!Number.isFinite(ms)) continue;
    if (ms < currStart) hasPriorWeekHistory = true;

    if (tx.type !== 'expense' || !tx.is_operational) continue;
    if (ms >= currStart && ms <= currEnd) currWeekOp += tx.amount;
    else if (ms >= prevStart && ms <= prevEnd) prevWeekOp += tx.amount;
  }

  if (hasPriorWeekHistory && currWeekOp > 0 && prevWeekOp > 0) {
    const pct = Math.round(((currWeekOp - prevWeekOp) / prevWeekOp) * 100);
    if (pct <= -3) {
      return {
        text: `Pengeluaran operasional 7 hari terakhir turun ${Math.abs(pct)}% dibanding minggu lalu.`,
        tone: 'positive',
      };
    }
    if (pct >= 3) {
      return {
        text: `Pengeluaran operasional 7 hari terakhir naik ${pct}% dibanding minggu lalu.`,
        tone: 'warning',
      };
    }
    return {
      text: 'Pengeluaran operasional 7 hari terakhir stabil dibanding minggu lalu.',
      tone: 'neutral',
    };
  }

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const monthTxs = filterTransactions(
    transactions,
    { startDate: monthStart, endDate: monthEnd },
    [],
    categories,
  );
  const monthOpSummary = computeReportSummary(
    monthTxs.filter((tx) => tx.is_operational),
    [],
    categories,
  );
  const monthSummary = computeReportSummary(monthTxs, [], categories);

  if (monthOpSummary.expenseByCategory.length > 0) {
    const top = monthOpSummary.expenseByCategory[0];
    return {
      text: `Pos operasional utama bulan ini: ${top.categoryName} (${top.percentage}% · ${formatIDR(top.amount)}).`,
      tone: 'neutral',
    };
  }

  if (monthSummary.expenseByCategory.length > 0) {
    const top = monthSummary.expenseByCategory[0];
    return {
      text: `Pos pengeluaran terbesar bulan ini: ${top.categoryName} (${formatIDR(top.amount)}).`,
      tone: 'neutral',
    };
  }

  if (monthSummary.cashflow.totalIncome > 0) {
    return {
      text: `Total pemasukan bulan ini tercatat ${formatIDR(monthSummary.cashflow.totalIncome)} (Rasio Tabungan ${monthSummary.cashflow.savingsRate}%).`,
      tone: 'positive',
    };
  }

  return {
    text: 'Catat transaksi harian Anda untuk mengaktifkan analisis Smart Pulse.',
    tone: 'neutral',
  };
}

export interface DailyCashflowPoint {
  dateKey: string;
  label: string;
  income: number;
  expense: number;
  net: number;
}

const shortDayMonthFormatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
});

const statementDateFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const statementTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function parseLocalCalendarDay(input: Date | string | null | undefined): Date | null {
  if (!input) return null;
  if (typeof input === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.trim());
    if (match) {
      return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }
    const parsed = new Date(input);
    return Number.isNaN(parsed.getTime())
      ? null
      : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }
  return Number.isNaN(input.getTime())
    ? null
    : new Date(input.getFullYear(), input.getMonth(), input.getDate());
}

export function computeDailyCashflowTrend(
  filteredTransactions: Transaction[],
  startDate?: Date | string | null,
  endDate?: Date | string | null,
): DailyCashflowPoint[] {
  const byDate = new Map<string, { income: number; expense: number }>();

  for (const tx of filteredTransactions) {
    if (tx.type === 'transfer') continue;
    const key = getLocalDateKey(tx.transaction_date);
    if (key === 'unknown') continue;
    const prev = byDate.get(key) ?? { income: 0, expense: 0 };
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'income') prev.income += amt;
    else if (tx.type === 'expense') prev.expense += amt;
    byDate.set(key, prev);
  }

  const startDay = parseLocalCalendarDay(startDate);
  const endDay = parseLocalCalendarDay(endDate);

  if (startDay && endDay && endDay.getTime() >= startDay.getTime()) {
    const rawDayCount = Math.round((endDay.getTime() - startDay.getTime()) / 86_400_000) + 1;
    if (rawDayCount <= 62) {
      // Trim empty leading zero-bar days before the user's first recorded transaction,
      // expanding backward up to 7 days minimum from endDay so short histories stay balanced.
      let effectiveStart = startDay;
      const activeKeys = Array.from(byDate.keys()).sort();
      if (activeKeys.length > 0 && rawDayCount > 7) {
        const firstActiveDay = parseLocalCalendarDay(activeKeys[0]);
        if (firstActiveDay && firstActiveDay.getTime() > startDay.getTime()) {
          const minBalancedStart = new Date(
            endDay.getFullYear(),
            endDay.getMonth(),
            endDay.getDate() - 6,
          );
          const candidate =
            firstActiveDay.getTime() < minBalancedStart.getTime()
              ? firstActiveDay
              : minBalancedStart;
          effectiveStart =
            candidate.getTime() > startDay.getTime() ? candidate : startDay;
        }
      }

      const dayCount =
        Math.round((endDay.getTime() - effectiveStart.getTime()) / 86_400_000) + 1;
      const points: DailyCashflowPoint[] = [];
      for (let i = 0; i < dayCount; i += 1) {
        const d = new Date(
          effectiveStart.getFullYear(),
          effectiveStart.getMonth(),
          effectiveStart.getDate() + i,
        );
        const dateKey = getLocalDateKey(d);
        const stats = byDate.get(dateKey) ?? { income: 0, expense: 0 };
        points.push({
          dateKey,
          label: shortDayMonthFormatter.format(d),
          income: stats.income,
          expense: stats.expense,
          net: stats.income - stats.expense,
        });
      }
      return points;
    }
  }

  return Array.from(byDate.keys())
    .sort()
    .map((dateKey) => {
      const [y, m, d] = dateKey.split('-').map(Number);
      const stats = byDate.get(dateKey) ?? { income: 0, expense: 0 };
      return {
        dateKey,
        label: shortDayMonthFormatter.format(new Date(y, m - 1, d)),
        income: stats.income,
        expense: stats.expense,
        net: stats.income - stats.expense,
      };
    });
}

export interface BankStatementRow {
  id: string;
  date: string;
  time: string;
  description: string;
  categoryName: string;
  accountLabel: string;
  amount: number;
  debit: number;
  credit: number;
  runningBalance: number;
  isInternalTransfer: boolean;
}

export interface BankStatementLedger {
  openingBalance: number;
  closingBalance: number;
  totalCredit: number;
  totalDebit: number;
  internalTransferVolume: number;
  rows: BankStatementRow[];
}

export function buildBankStatementLedger(params: {
  allTransactions: Transaction[];
  filteredTransactions: Transaction[];
  targetAccounts: Account[];
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  allAccounts?: Account[];
  allCategories?: Category[];
}): BankStatementLedger {
  const {
    allTransactions,
    filteredTransactions,
    targetAccounts,
    endDate,
    allAccounts = [],
    allCategories = [],
  } = params;

  const targetIds = new Set(targetAccounts.map((a) => a.id));
  const currentBalance = targetAccounts.reduce((sum, a) => sum + (Number(a.balance) || 0), 0);

  const accountById = new Map<string, Account>();
  for (const acc of allAccounts) accountById.set(acc.id, acc);
  for (const acc of targetAccounts) accountById.set(acc.id, acc);

  const categoryById = new Map<string, Category>();
  for (const cat of allCategories) categoryById.set(cat.id, cat);

  const getDelta = (tx: Transaction): number => {
    const amt = Number(tx.amount) || 0;
    if (tx.type === 'income') return targetIds.has(tx.account_id) ? amt : 0;
    if (tx.type === 'expense') return targetIds.has(tx.account_id) ? -amt : 0;
    if (tx.type === 'transfer') {
      const fromIn = targetIds.has(tx.account_id);
      const toIn = tx.to_account_id !== null && targetIds.has(tx.to_account_id);
      if (fromIn && !toIn) return -amt;
      if (!fromIn && toIn) return amt;
      return 0;
    }
    return 0;
  };

  const endMs = parseBoundaryMs(endDate, true);
  let afterEndDelta = 0;
  if (endMs !== null) {
    for (const tx of allTransactions) {
      const ms = new Date(tx.transaction_date).getTime();
      if (Number.isFinite(ms) && ms > endMs) {
        afterEndDelta += getDelta(tx);
      }
    }
  }

  const closingBalance = currentBalance - afterEndDelta;

  const sorted = [...filteredTransactions].sort((a, b) => {
    const ta = new Date(a.transaction_date).getTime();
    const tb = new Date(b.transaction_date).getTime();
    if (ta !== tb) return ta - tb;
    const ca = new Date(a.created_at).getTime();
    const cb = new Date(b.created_at).getTime();
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });

  const periodDelta = sorted.reduce((sum, tx) => sum + getDelta(tx), 0);
  const openingBalance = closingBalance - periodDelta;

  let running = openingBalance;
  let totalCredit = 0;
  let totalDebit = 0;
  let internalTransferVolume = 0;

  const rows: BankStatementRow[] = sorted.map((tx) => {
    const amt = Number(tx.amount) || 0;
    const fromIn = targetIds.has(tx.account_id);
    const toIn = tx.to_account_id !== null && targetIds.has(tx.to_account_id);
    const isInternalTransfer = tx.type === 'transfer' && fromIn && toIn;

    let credit = 0;
    let debit = 0;

    if (tx.type === 'income' && fromIn) {
      credit = amt;
    } else if (tx.type === 'expense' && fromIn) {
      debit = amt;
    } else if (tx.type === 'transfer') {
      if (isInternalTransfer) {
        internalTransferVolume += amt;
      } else if (fromIn) {
        debit = amt;
      } else if (toIn) {
        credit = amt;
      }
    }

    totalCredit += credit;
    totalDebit += debit;
    running += credit - debit;

    const txDate = new Date(tx.transaction_date);
    const fromName = accountById.get(tx.account_id)?.name ?? 'Rekening';
    const toName = tx.to_account_id ? (accountById.get(tx.to_account_id)?.name ?? 'Rekening') : '';
    const accountLabel = tx.type === 'transfer' && toName ? `${fromName} -> ${toName}` : fromName;

    const categoryName =
      tx.type === 'transfer'
        ? isInternalTransfer
          ? 'Mutasi Internal'
          : 'Transfer'
        : tx.category_id
          ? (categoryById.get(tx.category_id)?.name ?? 'Tanpa Kategori')
          : isBalanceAdjustmentTx(tx)
            ? 'Penyesuaian Saldo'
            : 'Tanpa Kategori';

    const description = tx.note?.trim() || categoryName;

    return {
      id: tx.id,
      date: Number.isNaN(txDate.getTime()) ? '-' : statementDateFormatter.format(txDate),
      time: Number.isNaN(txDate.getTime()) ? '' : statementTimeFormatter.format(txDate),
      description,
      categoryName,
      accountLabel,
      amount: amt,
      debit,
      credit,
      runningBalance: running,
      isInternalTransfer,
    };
  });

  return {
    openingBalance,
    closingBalance,
    totalCredit,
    totalDebit,
    internalTransferVolume,
    rows,
  };
}
