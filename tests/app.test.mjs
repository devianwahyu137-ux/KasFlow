import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import {
  computeMonthlySavingsRecommendation,
  findMissingDefaultCategories,
  formatIDR,
  formatThousandInput,
  formatTransactionGroupLabel,
  getLocalDateKey,
  getPocketProgress,
  isNonOperationalCategoryName,
  parseIDRInput,
  SAVINGS_PURPOSE_PRESETS,
} from '../src/lib/supabase.ts';
import {
  exportFinancialReportXlsx,
  IDR_EXCEL_FORMAT,
} from '../src/utils/excelExporter.ts';
import { exportBankStatementPdf } from '../src/utils/pdfStatementExporter.ts';
import {
  buildAiCopilotContext,
  validateAiCopilotResponse,
} from '../src/utils/aiCopilotValidator.ts';
import {
  buildBankStatementLedger,
  computeDailyCashflowTrend,
  computeMonthlyCashflowComparison,
  computeReportSummary,
  computeSmartPulse,
  filterTransactions,
} from '../src/utils/reportAggregator.ts';

test('formatIDR formats Indonesian Rupiah and guards invalid/negative-zero inputs', () => {
  const norm = (s) => s.replace(/\u00a0/g, ' ');
  assert.equal(norm(formatIDR(0)), 'Rp 0');
  assert.equal(norm(formatIDR(-0)), 'Rp 0');
  assert.equal(norm(formatIDR(NaN)), 'Rp 0');
  assert.equal(norm(formatIDR(Infinity)), 'Rp 0');
  assert.equal(norm(formatIDR(150000)), 'Rp 150.000');
  assert.equal(norm(formatIDR(-25000)), '-Rp 25.000');
});

test('parseIDRInput and formatThousandInput handle Indonesian dot separators cleanly', () => {
  assert.equal(parseIDRInput(''), 0);
  assert.equal(parseIDRInput('Rp 150.000'), 150000);
  assert.equal(parseIDRInput('25.000abc'), 25000);
  assert.equal(parseIDRInput('0'), 0);

  assert.equal(formatThousandInput(0), '');
  assert.equal(formatThousandInput(0, true), '0');
  assert.equal(formatThousandInput(150000), '150.000');
  assert.equal(formatThousandInput(2500), '2.500');
});

test('local date grouping labels Hari Ini, Kemarin, and older Indonesian dates', () => {
  const now = new Date(2026, 10, 30, 14, 0, 0);
  assert.equal(formatTransactionGroupLabel(getLocalDateKey(now), now), 'Hari Ini');

  const yesterday = new Date(2026, 10, 29, 23, 30, 0);
  assert.equal(formatTransactionGroupLabel(getLocalDateKey(yesterday), now), 'Kemarin');

  const older = new Date(2026, 10, 20, 9, 0, 0);
  assert.match(formatTransactionGroupLabel(getLocalDateKey(older), now), /20 Nov 2026/);
});

test('001_initial_schema.sql includes required tables, RLS, and 12 seeded categories', () => {
  const sql = fs.readFileSync(
    new URL('../supabase/migrations/001_initial_schema.sql', import.meta.url),
    'utf8',
  );

  for (const table of ['public.accounts', 'public.categories', 'public.transactions']) {
    assert.match(sql, new RegExp(`create table if not exists ${table}`, 'i'));
    assert.match(sql, new RegExp(`alter table ${table} enable row level security`, 'i'));
  }

  for (const cat of [
    'Makan & Minum',
    'Kopi & Jajan',
    'Transportasi',
    'Tagihan & Kos',
    'Belanja & Gaya Hidup',
    'Sedekah & Sosial',
    'Biaya Admin Bank',
    'Pemasukan Utama',
    'Profit Trading & Investasi',
    'Bonus & Cashback',
    'Lainnya',
  ]) {
    assert.ok(sql.includes(`'${cat}'`), `Missing seeded category: ${cat}`);
  }
  assert.match(sql, /on_auth_user_created/);
});

test('002_sprint2_transactions_rpc.sql defines SECURITY INVOKER atomic RPCs and grants', () => {
  const sql = fs.readFileSync(
    new URL('../supabase/migrations/002_sprint2_transactions_rpc.sql', import.meta.url),
    'utf8',
  );

  for (const fn of [
    'public.record_transaction',
    'public.delete_transaction_and_revert',
    'public.reconcile_account_balance',
  ]) {
    assert.match(sql, new RegExp(`create or replace function ${fn}`, 'i'));
    assert.match(sql, new RegExp(`grant execute on function ${fn}`, 'i'));
  }

  assert.match(sql, /security invoker/i);
  assert.match(sql, /Biaya Admin Bank/);
  assert.match(sql, /Biaya Admin Transfer/);
  assert.match(sql, /p_pass_through_expense/);
  assert.match(sql, /Penyesuaian Saldo/);
});

test('zero-friction auto-auth config and simplified fallback AuthPage are in place', () => {
  const envExample = fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(envExample, /^VITE_OWNER_EMAIL=/m);
  assert.match(envExample, /^VITE_OWNER_PASSWORD=/m);

  const authHook = fs.readFileSync(new URL('../src/hooks/useAuth.tsx', import.meta.url), 'utf8');
  assert.match(authHook, /VITE_OWNER_EMAIL/);
  assert.match(authHook, /VITE_OWNER_PASSWORD/);
  assert.match(authHook, /kasflow_auto_owner/);
  assert.match(authHook, /kasflow_manual_logout/);
  assert.match(authHook, /@kasflow\.local/);
  assert.match(authHook, /signInWithPassword/);

  const authPage = fs.readFileSync(new URL('../src/pages/AuthPage.tsx', import.meta.url), 'utf8');
  assert.match(authPage, /Masuk dengan Akun Terdaftar/);
  assert.match(authPage, /Buat Sesi Lokal Baru/);
  assert.match(authPage, /Confirm email/);
  assert.doesNotMatch(authPage, /cek kotak masuk|Daftar Akun/i);
});

test('getPocketProgress computes clamped percentage and remaining shortfall', () => {
  assert.deepEqual(getPocketProgress(250000, 1000000), { percent: 25, remaining: 750000 });
  assert.deepEqual(getPocketProgress(1200000, 1000000), { percent: 100, remaining: 0 });
  assert.deepEqual(getPocketProgress(0, 0), { percent: 0, remaining: 0 });
  assert.deepEqual(getPocketProgress(100000, null), { percent: 0, remaining: 0 });
  assert.deepEqual(getPocketProgress(-50000, 500000), { percent: 0, remaining: 550000 });
});

test('003_sprint3_pockets_and_presets.sql defines presets RLS and pocket RPCs', () => {
  const sql = fs.readFileSync(
    new URL('../supabase/migrations/003_sprint3_pockets_and_presets.sql', import.meta.url),
    'utf8',
  );

  assert.match(sql, /create table if not exists public\.transaction_presets/i);
  assert.match(sql, /alter table public\.transaction_presets enable row level security/i);
  assert.match(sql, /create or replace function public\.reset_routine_pocket/i);
  assert.match(sql, /create or replace function public\.archive_pocket/i);
  assert.match(sql, /security invoker/i);
  assert.match(sql, /Reset Pocket Rutin/);
  assert.match(sql, /Sisa Saldo Arsip Pocket/);
});

test('reportAggregator filters accurately and excludes transfers from income/expense totals', () => {
  const accounts = [
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 2000000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'pkt-sepatu',
      user_id: 'u1',
      name: 'Pocket Sepatu',
      type: 'bank',
      parent_account_id: 'acc-jago',
      pocket_type: 'goal',
      target_amount: 1000000,
      balance: 500000,
      color: '#F59E0B',
      icon: 'piggy-bank',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'acc-cash',
      user_id: 'u1',
      name: 'Tunai',
      type: 'cash',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 300000,
      color: '#FAFAFA',
      icon: 'banknote',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];

  const categories = [
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-kopi', user_id: 'u1', name: 'Kopi & Jajan', type: 'expense', icon: 'coffee', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-gaji', user_id: 'u1', name: 'Pemasukan Utama', type: 'income', icon: 'briefcase', created_at: '2026-11-01T00:00:00Z' },
  ];

  const txs = [
    {
      id: 't1',
      user_id: 'u1',
      type: 'income',
      amount: 1000000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-gaji',
      is_operational: true,
      note: 'Gaji',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-05T10:00:00Z',
      created_at: '2026-11-05T10:00:00Z',
    },
    {
      id: 't2',
      user_id: 'u1',
      type: 'transfer',
      amount: 500000,
      account_id: 'acc-jago',
      to_account_id: 'pkt-sepatu',
      category_id: null,
      is_operational: false,
      note: 'Sisihkan sepatu',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-06T10:00:00Z',
      created_at: '2026-11-06T10:00:00Z',
    },
    {
      id: 't3',
      user_id: 'u1',
      type: 'expense',
      amount: 75000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: 'Nasi padang',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-10T12:00:00Z',
      created_at: '2026-11-10T12:00:00Z',
    },
    {
      id: 't4',
      user_id: 'u1',
      type: 'expense',
      amount: 25000,
      account_id: 'acc-cash',
      to_account_id: null,
      category_id: 'cat-kopi',
      is_operational: true,
      note: 'Es kopi',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-11T09:00:00Z',
      created_at: '2026-11-11T09:00:00Z',
    },
    {
      id: 't5',
      user_id: 'u1',
      type: 'expense',
      amount: 200000,
      account_id: 'pkt-sepatu',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: false,
      note: 'Non op test',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-12T09:00:00Z',
      created_at: '2026-11-12T09:00:00Z',
    },
  ];

  // Overall summary: transfer must NOT inflate income/expense
  const fullSummary = computeReportSummary(txs, accounts, categories);
  assert.equal(fullSummary.cashflow.totalIncome, 1000000);
  assert.equal(fullSummary.cashflow.totalExpense, 300000);
  assert.equal(fullSummary.cashflow.netCashflow, 700000);
  assert.equal(fullSummary.cashflow.totalTransfer, 500000);

  // Percentages sum cleanly
  const pctSum = fullSummary.expenseByCategory.reduce((s, c) => s + c.percentage, 0);
  assert.ok(Math.abs(pctSum - 100) < 0.5);
  assert.equal(fullSummary.expenseByCategory[0].categoryId, 'cat-makan');

  // Filter by main account with includeChildPockets=true vs false
  const jagoWithPockets = filterTransactions(
    txs,
    { accountId: 'acc-jago', includeChildPockets: true },
    accounts,
    categories,
  );
  assert.deepEqual(
    jagoWithPockets.map((t) => t.id),
    ['t1', 't2', 't3', 't5'],
  );

  const jagoOnly = filterTransactions(
    txs,
    { accountId: 'acc-jago', includeChildPockets: false },
    accounts,
    categories,
  );
  assert.deepEqual(
    jagoOnly.map((t) => t.id),
    ['t1', 't2', 't3'],
  );

  // Operational scope + search filter
  const opCoffee = filterTransactions(
    txs,
    { operationalScope: 'operational', searchQuery: 'kopi' },
    accounts,
    categories,
  );
  assert.deepEqual(
    opCoffee.map((t) => t.id),
    ['t4'],
  );
});

test('exportFinancialReportXlsx builds a valid 4-sheet workbook with accurate totals', async () => {
  const accounts = [
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 2000000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'pkt-sepatu',
      user_id: 'u1',
      name: 'Pocket Sepatu',
      type: 'bank',
      parent_account_id: 'acc-jago',
      pocket_type: 'goal',
      target_amount: 1000000,
      balance: 400000,
      color: '#F59E0B',
      icon: 'piggy-bank',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];

  const categories = [
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-gaji', user_id: 'u1', name: 'Pemasukan Utama', type: 'income', icon: 'briefcase', created_at: '2026-11-01T00:00:00Z' },
  ];

  const txs = [
    {
      id: 't1',
      user_id: 'u1',
      type: 'income',
      amount: 1500000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-gaji',
      is_operational: true,
      note: 'Bonus proyek',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-10T10:00:00Z',
      created_at: '2026-11-10T10:00:00Z',
    },
    {
      id: 't2',
      user_id: 'u1',
      type: 'expense',
      amount: 120000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: 'Makan malam',
      source: 'telegram',
      external_ref_id: 'tg-1',
      transaction_date: '2026-11-11T19:00:00Z',
      created_at: '2026-11-11T19:00:00Z',
    },
    {
      id: 't3',
      user_id: 'u1',
      type: 'transfer',
      amount: 400000,
      account_id: 'acc-jago',
      to_account_id: 'pkt-sepatu',
      category_id: null,
      is_operational: false,
      note: 'Alokasi sepatu',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-12T08:00:00Z',
      created_at: '2026-11-12T08:00:00Z',
    },
  ];

  const wb = await exportFinancialReportXlsx({
    transactions: txs,
    allAccounts: accounts,
    allCategories: categories,
    filterLabel: 'Bulan Ini',
    accountFilterLabel: 'Semua Rekening',
    scopeLabel: 'Semua',
  });

  const rawBuf = await wb.xlsx.writeBuffer();
  const parsed = new ExcelJS.Workbook();
  await parsed.xlsx.load(rawBuf);

  assert.deepEqual(
    parsed.worksheets.map((s) => s.name),
    ['Ringkasan Laporan', 'Rekap Kategori', 'Target & Pocket', 'Log Transaksi'],
  );

  const summarySheet = parsed.getWorksheet('Ringkasan Laporan');
  const unwrap = (v) => (v && typeof v === 'object' && 'result' in v ? v.result : v);
  const cashflowTotals = new Map();
  const cashflowFormulas = new Map();
  summarySheet.eachRow((row) => {
    const label = row.getCell(1).value;
    if (typeof label === 'string') {
      const rawVal = row.getCell(2).value;
      cashflowTotals.set(label, unwrap(rawVal));
      if (rawVal && typeof rawVal === 'object' && 'formula' in rawVal) {
        cashflowFormulas.set(label, rawVal.formula);
      }
    }
  });
  assert.equal(cashflowTotals.get('Total Pemasukan'), 1500000);
  assert.equal(cashflowTotals.get('Total Pengeluaran'), 120000);
  assert.equal(cashflowTotals.get('Arus Kas Bersih'), 1380000);
  assert.equal(cashflowTotals.get('Total Mutasi Transfer'), 400000);
  assert.equal(cashflowFormulas.get('Arus Kas Bersih'), 'B8-B9');
  assert.match(cashflowFormulas.get('Total Pemasukan'), /^SUMIF\(/);
  assert.match(cashflowFormulas.get('Rasio Tabungan (%)'), /^IF\(B8>0,\(B8-B9\)\/B8,0\)$/);
  assert.equal(summarySheet.getRow(8).getCell(2).numFmt, IDR_EXCEL_FORMAT);

  // Columns D-G on Ringkasan Laporan must have minimum width >= 20 and all A-I cols explicit widths
  for (let col = 4; col <= 7; col += 1) {
    assert.ok((summarySheet.getColumn(col).width ?? 0) >= 20, `Col ${col} too narrow`);
  }
  for (let col = 1; col <= 9; col += 1) {
    assert.ok((summarySheet.getColumn(col).width ?? 0) >= 14, `Col ${col} missing width`);
  }

  // Rekap Kategori uses live =SUM(...) and percentage formulas
  const categorySheet = parsed.getWorksheet('Rekap Kategori');
  let foundSumFormula = false;
  categorySheet.eachRow((row) => {
    const label = row.getCell(2).value;
    if (label === 'Total Pengeluaran') {
      const sumFormula = row.getCell(4).value;
      assert.ok(sumFormula && typeof sumFormula === 'object' && 'formula' in sumFormula);
      assert.match(sumFormula.formula, /^SUM\(/);
      assert.equal(sumFormula.result, 120000);
      foundSumFormula = true;
    }
  });
  assert.ok(foundSumFormula);

  const pocketSheet = parsed.getWorksheet('Target & Pocket');
  assert.equal(pocketSheet.getRow(1).getCell(3).value, 'Jenis / Tujuan');
  assert.equal(pocketSheet.getRow(1).getCell(4).value, 'Mode');
  assert.equal(pocketSheet.getRow(2).getCell(1).value, 'Pocket Sepatu');
  assert.equal(pocketSheet.getRow(2).getCell(2).value, 'Bank Jago');
  assert.equal(pocketSheet.getRow(2).getCell(4).value, 'Berbasis Target');
  assert.equal(pocketSheet.getRow(2).getCell(5).value, 400000);
  assert.equal(pocketSheet.getRow(2).getCell(6).value, 1000000);
  assert.equal(pocketSheet.getRow(2).getCell(7).value, 40);
  assert.equal(pocketSheet.getRow(2).getCell(8).value, 600000);

  const logSheet = parsed.getWorksheet('Log Transaksi');
  assert.equal(logSheet.rowCount, 4); // 1 header + 3 transactions
  assert.equal(logSheet.getRow(3).getCell(8).value, 'Telegram');
});

test('pagination guard and PWA NetworkOnly Supabase caching are configured', () => {
  const txHook = fs.readFileSync(new URL('../src/hooks/useTransactions.ts', import.meta.url), 'utf8');
  assert.match(txHook, /PAGE_SIZE\s*=\s*1000/);
  assert.match(txHook, /\.range\(/);

  const viteCfg = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(viteCfg, /VitePWA/);
  assert.match(viteCfg, /NetworkOnly/);
  assert.match(viteCfg, /supabase\.co/);
});

test('computeSmartPulse compares weekly operational spending and highlights top category', () => {
  const categories = [
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-01T00:00:00Z' },
  ];
  const now = new Date(2026, 10, 30, 12, 0, 0);

  const txs = [
    {
      id: 'w1',
      user_id: 'u1',
      type: 'expense',
      amount: 100000,
      account_id: 'a1',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: null,
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 28, 10, 0, 0).toISOString(),
      created_at: '2026-11-28T10:00:00Z',
    },
    {
      id: 'w0',
      user_id: 'u1',
      type: 'expense',
      amount: 200000,
      account_id: 'a1',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: null,
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 20, 10, 0, 0).toISOString(),
      created_at: '2026-11-20T10:00:00Z',
    },
  ];

  const pulse = computeSmartPulse(txs, categories, now);
  assert.equal(pulse.tone, 'positive');
  assert.match(pulse.text, /turun 50%/);

  const monthOnly = computeSmartPulse([txs[0]], categories, now);
  assert.match(monthOnly.text, /Makan & Minum/);
});

test('Stage 1 CSS tokens define light root and dark theme variables', () => {
  const css = fs.readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.match(css, /--bg-app:\s*#F4F6F9/);
  assert.match(css, /--bg-surface:\s*#FFFFFF/);
  assert.match(css, /--bg-app:\s*#09090B/);
  assert.match(css, /--bg-surface:\s*#121215/);
});

test('computeDailyCashflowTrend fills continuous range and excludes transfers', () => {
  const txs = [
    {
      id: 'd1',
      user_id: 'u1',
      type: 'income',
      amount: 500000,
      account_id: 'a1',
      to_account_id: null,
      category_id: null,
      is_operational: true,
      note: null,
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 10, 9, 0, 0).toISOString(),
      created_at: '2026-11-10T09:00:00Z',
    },
    {
      id: 'd2',
      user_id: 'u1',
      type: 'expense',
      amount: 120000,
      account_id: 'a1',
      to_account_id: null,
      category_id: null,
      is_operational: true,
      note: null,
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 12, 14, 0, 0).toISOString(),
      created_at: '2026-11-12T14:00:00Z',
    },
    {
      id: 'd3',
      user_id: 'u1',
      type: 'transfer',
      amount: 300000,
      account_id: 'a1',
      to_account_id: 'p1',
      category_id: null,
      is_operational: false,
      note: null,
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 11, 10, 0, 0).toISOString(),
      created_at: '2026-11-11T10:00:00Z',
    },
  ];

  const trend = computeDailyCashflowTrend(txs, '2026-11-10', '2026-11-12');
  assert.equal(trend.length, 3);
  assert.equal(trend[0].income, 500000);
  assert.equal(trend[1].income, 0);
  assert.equal(trend[1].expense, 0);
  assert.equal(trend[2].expense, 120000);
  assert.equal(trend[2].net, -120000);
});

test('buildBankStatementLedger computes opening, running, closing balances and generates PDF', async () => {
  const accounts = [
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 850000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'pkt-sepatu',
      user_id: 'u1',
      name: 'Pocket Sepatu',
      type: 'bank',
      parent_account_id: 'acc-jago',
      pocket_type: 'goal',
      target_amount: 1000000,
      balance: 250000,
      color: '#F59E0B',
      icon: 'piggy-bank',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];
  // Combined current balance = 1,100,000. After endDate (Nov 15), there is a -100,000 expense,
  // so closingBalance at Nov 15 must be 1,200,000.
  const categories = [
    { id: 'cat-gaji', user_id: 'u1', name: 'Pemasukan Utama', type: 'income', icon: 'briefcase', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-01T00:00:00Z' },
  ];

  const allTxs = [
    {
      id: 'tx-1',
      user_id: 'u1',
      type: 'income',
      amount: 1000000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-gaji',
      is_operational: true,
      note: 'Gaji',
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 5, 10, 0, 0).toISOString(),
      created_at: '2026-11-05T10:00:00Z',
    },
    {
      id: 'tx-2',
      user_id: 'u1',
      type: 'transfer',
      amount: 250000,
      account_id: 'acc-jago',
      to_account_id: 'pkt-sepatu',
      category_id: null,
      is_operational: false,
      note: 'Alokasi sepatu',
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 8, 12, 0, 0).toISOString(),
      created_at: '2026-11-08T12:00:00Z',
    },
    {
      id: 'tx-3',
      user_id: 'u1',
      type: 'expense',
      amount: 200000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: 'Belanja dapur',
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 10, 18, 0, 0).toISOString(),
      created_at: '2026-11-10T18:00:00Z',
    },
    {
      id: 'tx-after',
      user_id: 'u1',
      type: 'expense',
      amount: 100000,
      account_id: 'acc-jago',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: 'Sesudah periode',
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 20, 18, 0, 0).toISOString(),
      created_at: '2026-11-20T18:00:00Z',
    },
  ];

  const periodTxs = filterTransactions(
    allTxs,
    { startDate: '2026-11-01', endDate: '2026-11-15' },
    accounts,
    categories,
  );

  const statement = buildBankStatementLedger({
    allTransactions: allTxs,
    filteredTransactions: periodTxs,
    targetAccounts: accounts,
    startDate: '2026-11-01',
    endDate: '2026-11-15',
    allAccounts: accounts,
    allCategories: categories,
  });

  assert.equal(statement.closingBalance, 1200000);
  assert.equal(statement.openingBalance, 400000);
  assert.equal(statement.totalCredit, 1000000);
  assert.equal(statement.totalDebit, 200000);
  assert.equal(statement.internalTransferVolume, 250000);
  assert.equal(statement.rows.length, 3);
  assert.equal(statement.rows[0].runningBalance, 1400000);
  assert.equal(statement.rows[1].isInternalTransfer, true);
  assert.equal(statement.rows[1].runningBalance, 1400000);
  assert.equal(statement.rows[2].runningBalance, 1200000);

  const summary = computeReportSummary(periodTxs, accounts, categories);
  const pdfDoc = await exportBankStatementPdf({
    statement,
    summary,
    pockets: [accounts[1]],
    allAccounts: accounts,
    ownerName: 'Peds',
    periodLabel: '1 - 15 Nov 2026',
    accountLabel: 'Semua Rekening',
    scopeLabel: 'Semua',
  });

  const pdfBytes = new Uint8Array(pdfDoc.output('arraybuffer'));
  const header = new TextDecoder().decode(pdfBytes.slice(0, 5));
  assert.equal(header, '%PDF-');
  assert.ok(pdfDoc.getNumberOfPages() >= 1);

  const viteCfg = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(viteCfg, /5 \* 1024 \* 1024/);
});

test('004_edit_transaction_rpc.sql defines SECURITY INVOKER update_transaction_and_adjust with row locking', () => {
  const sql = fs.readFileSync(
    new URL('../supabase/migrations/004_edit_transaction_rpc.sql', import.meta.url),
    'utf8',
  );

  assert.match(sql, /create or replace function public\.update_transaction_and_adjust/i);
  assert.match(sql, /security invoker/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /order by id/i);
  assert.match(sql, /grant execute on function public\.update_transaction_and_adjust.*to authenticated/is);
});

test('computeReportSummary computes savingsRate accurately including zero-income and deficit edge cases', () => {
  const accounts = [
    {
      id: 'a1',
      user_id: 'u1',
      name: 'BCA',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 1000000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];
  const categories = [];
  const mkTx = (id, type, amount) => ({
    id,
    user_id: 'u1',
    type,
    amount,
    account_id: 'a1',
    to_account_id: null,
    category_id: null,
    is_operational: true,
    note: null,
    source: 'web',
    external_ref_id: null,
    transaction_date: '2026-11-10T10:00:00Z',
    created_at: '2026-11-10T10:00:00Z',
  });

  // Positive savings: 1,000,000 income - 250,000 expense => 75%
  const positive = computeReportSummary(
    [mkTx('1', 'income', 1000000), mkTx('2', 'expense', 250000)],
    accounts,
    categories,
  );
  assert.equal(positive.cashflow.savingsRate, 75);

  // Deficit: 500,000 income - 750,000 expense => -50%
  const deficit = computeReportSummary(
    [mkTx('3', 'income', 500000), mkTx('4', 'expense', 750000)],
    accounts,
    categories,
  );
  assert.equal(deficit.cashflow.savingsRate, -50);

  // Zero income edge case => 0% (no NaN / Infinity)
  const zeroInc = computeReportSummary([mkTx('5', 'expense', 100000)], accounts, categories);
  assert.equal(zeroInc.cashflow.savingsRate, 0);
});

test('cloud preferences sync and filtered PDF statement labeling are wired', async () => {
  const prefsSrc = fs.readFileSync(new URL('../src/hooks/usePreferences.ts', import.meta.url), 'utf8');
  assert.match(prefsSrc, /supabase\.auth\.updateUser/);
  assert.match(prefsSrc, /kasflow_prefs/);

  const pdfSrc = fs.readFileSync(
    new URL('../src/utils/pdfStatementExporter.ts', import.meta.url),
    'utf8',
  );
  assert.match(pdfSrc, /Akumulasi Awal Filter/);
  assert.match(pdfSrc, /isFilteredView/);

  const accounts = [
    {
      id: 'a1',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 500000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];
  const statement = buildBankStatementLedger({
    allTransactions: [],
    filteredTransactions: [],
    targetAccounts: accounts,
    allAccounts: accounts,
    allCategories: [],
  });
  const summary = computeReportSummary([], accounts, []);
  const filteredPdf = await exportBankStatementPdf({
    statement,
    summary,
    pockets: [],
    allAccounts: accounts,
    ownerName: 'Peds',
    periodLabel: 'Bulan Ini',
    accountLabel: 'Bank Jago',
    scopeLabel: 'Operasional',
    isFilteredView: true,
  });
  assert.ok(filteredPdf.getNumberOfPages() >= 1);
});

test('vercel.json SPA rewrite excludes /api and AkunPage cloud sync polish are configured', () => {
  const vercelRaw = fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  const vercelCfg = JSON.parse(vercelRaw);
  assert.deepEqual(vercelCfg, {
    rewrites: [{ source: '/((?!api/).*)', destination: '/index.html' }],
  });

  const akunPage = fs.readFileSync(new URL('../src/pages/AkunPage.tsx', import.meta.url), 'utf8');
  assert.match(akunPage, /Salin Email/);
  assert.match(akunPage, /Tersalin/);
  assert.match(akunPage, /Tersinkron Cloud/);
  assert.match(akunPage, /Ganti \/ Masuk Akun Lain/);
});

test('Smart Pulse prior-week guard, trimmed trend timeline, MoM comparison, and 1-page PDF statement', async () => {
  const now = new Date(2026, 10, 30, 12, 0, 0);
  const categories = [
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-25T00:00:00Z' },
  ];

  // Without prior-week history (>7 days ago), Smart Pulse must not show week-over-week comparison
  const recentOnlyTxs = [
    {
      id: 'r1',
      user_id: 'u1',
      type: 'expense',
      amount: 50000,
      account_id: 'a1',
      to_account_id: null,
      category_id: 'cat-makan',
      is_operational: true,
      note: 'Makan',
      source: 'web',
      external_ref_id: null,
      transaction_date: new Date(2026, 10, 28, 10, 0, 0).toISOString(),
      created_at: '2026-11-28T10:00:00Z',
    },
  ];
  const recentPulse = computeSmartPulse(recentOnlyTxs, categories, now);
  assert.doesNotMatch(recentPulse.text, /dibanding minggu lalu/);
  assert.match(recentPulse.text, /Makan & Minum/);

  // Trimmed leading empty days in computeDailyCashflowTrend (1 Nov..30 Nov with first tx on 25 Nov => trims Nov 1..23, shows 7 days Nov 24..30)
  const singleLateTx = [
    {
      ...recentOnlyTxs[0],
      transaction_date: new Date(2026, 10, 25, 10, 0, 0).toISOString(),
    },
  ];
  const trimmedTrend = computeDailyCashflowTrend(singleLateTx, '2026-11-01', '2026-11-30');
  assert.equal(trimmedTrend.length, 7);
  assert.equal(trimmedTrend[0].dateKey, '2026-11-24');
  assert.equal(trimmedTrend[6].dateKey, '2026-11-30');

  // MoM comparison calculates % only when prev month history exists
  const momTxs = [
    {
      ...recentOnlyTxs[0],
      id: 'curr-inc',
      type: 'income',
      amount: 1200000,
      transaction_date: new Date(2026, 10, 10, 10, 0, 0).toISOString(),
    },
    {
      ...recentOnlyTxs[0],
      id: 'prev-inc',
      type: 'income',
      amount: 1000000,
      transaction_date: new Date(2026, 9, 10, 10, 0, 0).toISOString(),
    },
  ];
  const mom = computeMonthlyCashflowComparison(momTxs, now);
  assert.equal(mom.hasPrevMonthData, true);
  assert.equal(mom.incomeMomPct, 20);
  assert.equal(mom.expenseMomPct, null);

  // PDF contains fixed "Mutasi Internal" spelling and fits 18 monthly txs on 1 page
  const pdfSrc = fs.readFileSync(
    new URL('../src/utils/pdfStatementExporter.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(pdfSrc, /Mutasi Intermal/);
  assert.match(pdfSrc, /Mutasi Internal/);

  const accounts = [
    {
      id: 'a1',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 2000000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];
  const batchTxs = Array.from({ length: 18 }, (_, i) => ({
    ...recentOnlyTxs[0],
    id: `tx-${i + 1}`,
    amount: 25000,
    note: `Transaksi ${i + 1}`,
    transaction_date: new Date(2026, 10, i + 1, 10, 0, 0).toISOString(),
  }));
  const statement = buildBankStatementLedger({
    allTransactions: batchTxs,
    filteredTransactions: batchTxs,
    targetAccounts: accounts,
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    allAccounts: accounts,
    allCategories: categories,
  });
  const summary = computeReportSummary(batchTxs, accounts, categories);
  const compactPdf = await exportBankStatementPdf({
    statement,
    summary,
    pockets: [],
    allAccounts: accounts,
    ownerName: 'Peds',
    periodLabel: 'Nov 2026',
    accountLabel: 'Semua Rekening',
    scopeLabel: 'Semua',
  });
  assert.equal(compactPdf.getNumberOfPages(), 1);
});

test('validateAiCopilotResponse enforces grounding, name fallback, clarification, and safety guardrails', () => {
  const accounts = [
    {
      id: 'acc-seabank',
      user_id: 'u1',
      name: 'SeaBank',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 300000,
      color: '#10B981',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 5000000,
      color: '#F59E0B',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'acc-cash',
      user_id: 'u1',
      name: 'Cash',
      type: 'cash',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 50000,
      color: '#FAFAFA',
      icon: 'banknote',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];

  const categories = [
    { id: 'cat-makan', user_id: 'u1', name: 'Makan & Minum', type: 'expense', icon: 'utensils', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-kopi', user_id: 'u1', name: 'Kopi & Jajan', type: 'expense', icon: 'coffee', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-lainnya', user_id: 'u1', name: 'Lainnya', type: 'expense', icon: 'tag', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-gaji', user_id: 'u1', name: 'Pemasukan Utama', type: 'income', icon: 'briefcase', created_at: '2026-11-01T00:00:00Z' },
  ];

  const recentTxs = [
    {
      id: 'tx-100',
      user_id: 'u1',
      type: 'expense',
      amount: 20000,
      account_id: 'acc-seabank',
      to_account_id: null,
      category_id: 'cat-kopi',
      is_operational: true,
      note: 'Es kopi',
      source: 'web',
      external_ref_id: null,
      transaction_date: '2026-11-30T10:00:00Z',
      created_at: '2026-11-30T10:00:00Z',
    },
  ];

  // 1. Valid single & multi-transaction mapping with safe execution (no guardrails triggered)
  const multi = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Dicatat 2 transaksi.',
      transactions: [
        {
          type: 'expense',
          amount: 22000,
          account_id: 'acc-seabank',
          category_id: 'cat-kopi',
          is_operational: true,
          note: 'Beli kopi',
        },
        {
          type: 'expense',
          amount: 5000,
          account_id: 'acc-cash',
          category_id: 'cat-lainnya',
          is_operational: true,
          note: 'Bayar parkir',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(multi.intent, 'create_transactions');
  assert.equal(multi.transactions.length, 2);
  assert.equal(multi.requiresConfirmation, false);
  assert.equal(multi.transactions[0].accountName, 'SeaBank');
  assert.equal(multi.transactions[1].accountName, 'Cash');

  // 2. Account name fallback (case-insensitive exact match)
  const byName = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Ok',
      transactions: [
        {
          type: 'expense',
          amount: 25000,
          account_id: 'seabank',
          category_id: 'wrong-type-or-id',
          is_operational: true,
          note: 'Makan siang',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(byName.intent, 'create_transactions');
  assert.equal(byName.transactions[0].accountId, 'acc-seabank');
  assert.equal(byName.transactions[0].categoryId, 'cat-lainnya');

  // 3. Invalid fabricated UUID rejection
  const fakeUuid = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Ok',
      transactions: [
        {
          type: 'expense',
          amount: 25000,
          account_id: '99999999-fake-uuid-0000',
          is_operational: true,
          note: 'Halusinasi',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(fakeUuid.intent, 'unsupported');
  assert.equal(fakeUuid.transactions.length, 0);
  assert.ok(fakeUuid.validationError);

  // 4. Missing account triggers clarification fallback with real main accounts
  const missingAcc = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Catat',
      transactions: [
        {
          type: 'expense',
          amount: 30000,
          account_id: '',
          is_operational: true,
          note: 'Sarapan',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(missingAcc.intent, 'needs_clarification');
  assert.deepEqual(missingAcc.clarificationOptions, ['SeaBank', 'Bank Jago', 'Cash']);

  // 5. Overdraft guardrail triggers forced confirmation
  const overdraft = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Ok',
      transactions: [
        {
          type: 'expense',
          amount: 100000,
          account_id: 'acc-cash',
          category_id: 'cat-makan',
          is_operational: true,
          note: 'Belanja besar cash',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(overdraft.intent, 'create_transactions');
  assert.equal(overdraft.requiresConfirmation, true);
  assert.match(overdraft.warningReasons[0], /Saldo Cash/i);

  // 6. High-value (>= Rp 2.500.000) guardrail triggers forced confirmation
  const highValue = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Ok',
      transactions: [
        {
          type: 'expense',
          amount: 2500000,
          account_id: 'acc-jago',
          category_id: 'cat-lainnya',
          is_operational: false,
          note: 'Beli USDT',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(highValue.requiresConfirmation, true);
  assert.match(highValue.warningReasons[0], /Nominal besar/i);

  // 7. Edit target verification rejects nonexistent ID and confirms valid ID
  const badEdit = validateAiCopilotResponse(
    {
      intent: 'edit_transaction',
      reply: 'Ok',
      editTargetId: 'non-existent-id',
      transactions: [
        {
          type: 'expense',
          amount: 35000,
          account_id: 'acc-seabank',
          is_operational: true,
          note: 'Es kopi',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
  );
  assert.equal(badEdit.intent, 'unsupported');
  assert.ok(badEdit.validationError);

  const apiSrc = fs.readFileSync(new URL('../api/ai-copilot.ts', import.meta.url), 'utf8');
  assert.match(apiSrc, /gemini-2\.5-flash/);
  assert.match(apiSrc, /GEMINI_API_KEY/);
  assert.match(apiSrc, /v1beta/);
  const drawerSrc = fs.readFileSync(
    new URL('../src/components/AiCopilotDrawer.tsx', import.meta.url),
    'utf8',
  );
  assert.match(drawerSrc, /Tulis transaksi atau tempel struk\.\.\./);
  const viteCfg = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(viteCfg, /navigateFallbackDenylist/);
  assert.match(viteCfg, /\/api\/ai-copilot/);
});

test('validateAiCopilotResponse validates create_account for bank accounts, pockets, and rejects invalid parent', () => {
  const existingAccounts = [
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 2000000,
      color: '#F59E0B',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
  ];

  // 1. Valid main bank creation
  const bankCreate = validateAiCopilotResponse(
    {
      intent: 'create_account',
      reply: 'Saya siapkan rekening SeaBank dengan saldo awal Rp 100.000.',
      newAccount: {
        name: 'SeaBank',
        account_type: 'bank',
        initial_balance: 100000,
        is_pocket: false,
        parent_account_id: null,
        target_amount: null,
        color: '#F97316',
      },
    },
    existingAccounts,
    [],
    [],
  );
  assert.equal(bankCreate.intent, 'create_account');
  assert.equal(bankCreate.requiresConfirmation, true);
  assert.deepEqual(bankCreate.newAccount, {
    name: 'SeaBank',
    accountType: 'bank',
    initialBalance: 100000,
    isPocket: false,
    parentAccountId: null,
    parentAccountName: null,
    targetAmount: null,
    color: '#F97316',
  });

  // 2. Valid sub-pocket creation linked to existing main account
  const pocketCreate = validateAiCopilotResponse(
    {
      intent: 'create_account',
      reply: 'Siap, pocket Dana Darurat di Bank Jago target Rp 5.000.000.',
      newAccount: {
        name: 'Dana Darurat',
        account_type: 'bank',
        initial_balance: 0,
        is_pocket: true,
        parent_account_id: 'acc-jago',
        target_amount: 5000000,
        color: '#10B981',
      },
    },
    existingAccounts,
    [],
    [],
  );
  assert.equal(pocketCreate.intent, 'create_account');
  assert.equal(pocketCreate.requiresConfirmation, true);
  assert.equal(pocketCreate.newAccount?.isPocket, true);
  assert.equal(pocketCreate.newAccount?.parentAccountId, 'acc-jago');
  assert.equal(pocketCreate.newAccount?.parentAccountName, 'Bank Jago');
  assert.equal(pocketCreate.newAccount?.targetAmount, 5000000);

  // 3. Reject pocket with fabricated/invalid parent account UUID
  const badPocket = validateAiCopilotResponse(
    {
      intent: 'create_account',
      reply: 'Ok',
      newAccount: {
        name: 'Dana Halu',
        account_type: 'bank',
        initial_balance: 0,
        is_pocket: true,
        parent_account_id: 'fake-parent-uuid',
        target_amount: 1000000,
        color: '#10B981',
      },
    },
    existingAccounts,
    [],
    [],
  );
  assert.equal(badPocket.intent, 'unsupported');
  assert.equal(badPocket.newAccount, undefined);
  assert.ok(badPocket.validationError);

  const drawerSrc = fs.readFileSync(
    new URL('../src/components/AiCopilotDrawer.tsx', import.meta.url),
    'utf8',
  );
  assert.match(drawerSrc, /Buat Sekarang/);
  assert.match(drawerSrc, /Buatkan rekening SeaBank saldo 100rb/);
  assert.match(drawerSrc, /!m\.isError && m\.action\?\.status !== 'error'/);

  const laporanSrc = fs.readFileSync(
    new URL('../src/pages/LaporanPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(laporanSrc, /barGap=\{4\}/);
  assert.match(laporanSrc, /maxBarSize=\{28\}/);
});

test('validateAiCopilotResponse supports mixed intent, duplicate guard, batch threshold, and source assertions', () => {
  const accounts = [
    {
      id: 'acc-bca-1',
      name: 'BCA Utama',
      account_type: 'bank',
      balance: 2000000,
      is_pocket: false,
      parent_account_id: null,
      color: '#3B82F6',
    },
  ];
  const categories = [
    { id: 'cat-makan', name: 'Makan & Minum', type: 'expense' },
    { id: 'cat-gaji', name: 'Gaji', type: 'income' },
  ];
  const recentTxs = [
    {
      id: 'tx-prev-1',
      account_id: 'acc-bca-1',
      category_id: 'cat-makan',
      type: 'expense',
      amount: 55000,
      note: 'Kopi Kenangan Sudirman',
      transaction_date: '2026-11-30T10:15:00+07:00',
    },
  ];

  // 1. Mixed intent: create account + transaction bound to __NEW_ACCOUNT__
  const mixed = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Membuat rekening SeaBank dan mencatat jajan kopi.',
      newAccount: {
        name: 'SeaBank',
        account_type: 'bank',
        initial_balance: 500000,
        is_pocket: false,
        color: '#F59E0B',
      },
      transactions: [
        {
          type: 'expense',
          amount: 35000,
          account_id: '__NEW_ACCOUNT__',
          category_id: 'cat-makan',
          note: 'Kopi Fore',
          transaction_date: '2026-11-30T11:00:00+07:00',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
    '2026-11-30T12:00:00+07:00',
  );
  assert.equal(mixed.intent, 'create_transactions');
  assert.equal(mixed.requiresConfirmation, true);
  assert.equal(mixed.newAccount?.name, 'SeaBank');
  assert.equal(mixed.transactions.length, 1);
  assert.equal(mixed.transactions[0].accountId, '__NEW_ACCOUNT__');
  assert.equal(mixed.transactions[0].accountName, 'SeaBank');

  // 2. Duplicate transaction warning on same day, amount, account, and similar note
  const duplicate = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Catat kopi.',
      transactions: [
        {
          type: 'expense',
          amount: 55000,
          account_id: 'acc-bca-1',
          category_id: 'cat-makan',
          note: 'Kopi Kenangan Sudirman',
          transaction_date: '2026-11-30T11:30:00+07:00',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
    '2026-11-30T12:00:00+07:00',
  );
  assert.equal(duplicate.requiresConfirmation, true);
  assert.ok(duplicate.warningReasons.some((w) => /duplikat/i.test(w)));

  // 3. Batch >= 3 transactions always requires confirmation
  const batch = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Catat 3 transaksi struk.',
      transactions: [
        {
          type: 'expense',
          amount: 20000,
          account_id: 'acc-bca-1',
          category_id: 'cat-makan',
          note: 'Sarapan',
          transaction_date: '2026-11-30T08:00:00+07:00',
        },
        {
          type: 'expense',
          amount: 45000,
          account_id: 'acc-bca-1',
          category_id: 'cat-makan',
          note: 'Makan siang',
          transaction_date: '2026-11-30T12:00:00+07:00',
        },
        {
          type: 'expense',
          amount: 15000,
          account_id: 'acc-bca-1',
          category_id: 'cat-makan',
          note: 'Parkir',
          transaction_date: '2026-11-30T12:30:00+07:00',
        },
      ],
    },
    accounts,
    categories,
    recentTxs,
    '2026-11-30T12:45:00+07:00',
  );
  assert.equal(batch.transactions.length, 3);
  assert.equal(batch.requiresConfirmation, true);
  assert.ok(batch.warningReasons.some((w) => /3 transaksi/i.test(w)));

  // 4. Verify UI & API hardening markers in source files
  const drawerSrc = fs.readFileSync(
    new URL('../src/components/AiCopilotDrawer.tsx', import.meta.url),
    'utf8',
  );
  assert.match(drawerSrc, /1600/);
  assert.match(drawerSrc, /0\.85/);
  assert.match(drawerSrc, /Zoom Gambar/);
  assert.match(drawerSrc, /Sesuaikan Saldo Riil/);
  assert.match(drawerSrc, /Simpan Semua/);

  const apiSrc = fs.readFileSync(
    new URL('../api/ai-copilot.ts', import.meta.url),
    'utf8',
  );
  assert.match(apiSrc, /__NEW_ACCOUNT__/);
  assert.match(apiSrc, /images/);
});

test('Tabunganku savings vaults, lifestyle categories, Excel/PDF modes, and expanded AI Copilot work cleanly', async () => {
  // 1. Lifestyle & non-operational categories seeding is idempotent & case-insensitive
  const existingCats = [
    { name: 'makan & minum', type: 'expense' },
    { name: 'pemasukan utama', type: 'income' },
  ];
  const missing = findMissingDefaultCategories(existingCats);
  const missingNames = missing.map((m) => m.name);
  assert.ok(missingNames.includes('Gym & Kesehatan'));
  assert.ok(missingNames.includes('Kuliah & Akademik'));
  assert.ok(missingNames.includes('Transportasi & Bensin'));
  assert.ok(missingNames.includes('Investasi & Trading'));
  assert.ok(missingNames.includes('Piutang & Talangan'));
  assert.ok(!missingNames.includes('Makan & Minum'));
  assert.ok(!missingNames.includes('Pemasukan Utama'));

  assert.equal(isNonOperationalCategoryName('Investasi & Trading'), true);
  assert.equal(isNonOperationalCategoryName('Piutang & Talangan'), true);
  assert.equal(isNonOperationalCategoryName('Gym & Kesehatan'), false);

  // 2. Savings presets & monthly recommendation math
  assert.ok(SAVINGS_PURPOSE_PRESETS.some((p) => p.label === 'Tabungan Nikah' && p.icon === 'heart'));
  assert.ok(SAVINGS_PURPOSE_PRESETS.some((p) => p.label === 'Dana Darurat' && p.icon === 'shield'));
  const rec = computeMonthlySavingsRecommendation(
    2_000_000,
    14_000_000,
    '2027-05-30',
    new Date(2026, 10, 30),
  );
  assert.deepEqual(rec, {
    monthsRemaining: 6,
    monthlyAmount: 2_000_000,
    remainingAmount: 12_000_000,
  });

  // 3. Excel & PDF exporters render Jenis / Tujuan and Bebas Target vs Berbasis Target accurately
  const accounts = [
    {
      id: 'acc-jago',
      user_id: 'u1',
      name: 'Bank Jago',
      type: 'bank',
      parent_account_id: null,
      pocket_type: 'main',
      target_amount: 0,
      balance: 5_000_000,
      color: '#F59E0B',
      icon: 'landmark',
      is_archived: false,
      created_at: '2026-11-01T00:00:00Z',
    },
    {
      id: 'tab-nikah',
      user_id: 'u1',
      name: 'Tabungan Nikah 2028',
      type: 'bank',
      parent_account_id: 'acc-jago',
      pocket_type: 'goal',
      target_amount: 50_000_000,
      balance: 2_000_000,
      color: '#EC4899',
      icon: 'heart',
      is_archived: false,
      created_at: '2026-11-02T00:00:00Z',
    },
    {
      id: 'tab-darurat',
      user_id: 'u1',
      name: 'Dana Jaga-Jaga',
      type: 'bank',
      parent_account_id: 'acc-jago',
      pocket_type: 'goal',
      target_amount: null,
      balance: 1_500_000,
      color: '#10B981',
      icon: 'shield',
      is_archived: false,
      created_at: '2026-11-03T00:00:00Z',
    },
  ];
  const savingsMeta = {
    'tab-nikah': {
      purposeLabel: 'Tabungan Nikah',
      icon: 'heart',
      targetDate: '2028-06-01',
    },
    'tab-darurat': {
      purposeLabel: 'Dana Darurat',
      icon: 'shield',
      targetDate: null,
    },
  };
  const categories = [
    { id: 'cat-gym', user_id: 'u1', name: 'Gym & Kesehatan', type: 'expense', icon: 'dumbbell', created_at: '2026-11-01T00:00:00Z' },
    { id: 'cat-inv', user_id: 'u1', name: 'Investasi & Trading', type: 'expense', icon: 'trending-up', created_at: '2026-11-01T00:00:00Z' },
  ];
  const wb = await exportFinancialReportXlsx({
    transactions: [],
    allAccounts: accounts,
    allCategories: categories,
    savingsMeta,
    filterLabel: 'Bulan Ini',
    accountFilterLabel: 'Semua Rekening',
    scopeLabel: 'Semua',
  });
  const parsedWb = new ExcelJS.Workbook();
  await parsedWb.xlsx.load(await wb.xlsx.writeBuffer());
  const pocketSheet = parsedWb.getWorksheet('Target & Pocket');
  assert.equal(pocketSheet.getRow(2).getCell(3).value, 'Tabungan Nikah');
  assert.equal(pocketSheet.getRow(2).getCell(4).value, 'Berbasis Target');
  assert.equal(pocketSheet.getRow(2).getCell(6).value, 50_000_000);
  assert.equal(pocketSheet.getRow(3).getCell(3).value, 'Dana Darurat');
  assert.equal(pocketSheet.getRow(3).getCell(4).value, 'Bebas Target');
  assert.equal(pocketSheet.getRow(3).getCell(6).value, '-');
  assert.equal(pocketSheet.getRow(3).getCell(7).value, '-');
  assert.equal(pocketSheet.getRow(3).getCell(8).value, '-');

  const summary = computeReportSummary([], accounts, categories);
  const statement = buildBankStatementLedger({
    allTransactions: [],
    filteredTransactions: [],
    targetAccounts: accounts,
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    allAccounts: accounts,
    allCategories: categories,
  });
  const pdfDoc = await exportBankStatementPdf({
    statement,
    summary,
    pockets: [accounts[1], accounts[2]],
    allAccounts: accounts,
    savingsMeta,
    ownerName: 'Peds',
    periodLabel: 'Nov 2026',
    accountLabel: 'Semua Rekening',
    scopeLabel: 'Semua',
  });
  assert.ok(pdfDoc.getNumberOfPages() >= 1);

  // 4. Expanded AI Copilot: custom Tabunganku creation, create_category, non-op auto-guard & richer context
  const nikahVault = validateAiCopilotResponse(
    {
      intent: 'create_account',
      reply: 'Saya siapkan Tabungan Nikah di Bank Jago target Rp 50.000.000 dengan alokasi awal Rp 2.000.000.',
      newAccount: {
        name: 'Tabungan Nikah',
        account_type: 'bank',
        initial_balance: 2_000_000,
        is_pocket: true,
        parent_account_id: 'acc-jago',
        purpose_label: 'Tabungan Nikah',
        target_amount: 50_000_000,
        target_date: '2028-06-01',
        color: '#EC4899',
      },
    },
    accounts,
    categories,
    [],
  );
  assert.equal(nikahVault.intent, 'create_account');
  assert.equal(nikahVault.requiresConfirmation, true);
  assert.equal(nikahVault.newAccount?.isPocket, true);
  assert.equal(nikahVault.newAccount?.purposeLabel, 'Tabungan Nikah');
  assert.equal(nikahVault.newAccount?.targetDate, '2028-06-01');
  assert.equal(nikahVault.newAccount?.initialBalance, 2_000_000);
  assert.equal(nikahVault.newAccount?.targetAmount, 50_000_000);

  const openEndedVault = validateAiCopilotResponse(
    {
      intent: 'create_account',
      reply: 'Siap, Tabungan Beli HP tanpa target di Bank Jago dengan setor awal Rp 1.500.000.',
      newAccount: {
        name: 'Beli HP',
        account_type: 'bank',
        initial_balance: 1_500_000,
        is_pocket: true,
        parent_account_id: 'acc-jago',
        purpose_label: 'Beli Barang / Gadget',
        target_amount: null,
        color: '#3B82F6',
      },
    },
    accounts,
    categories,
    [],
  );
  assert.equal(openEndedVault.newAccount?.targetAmount, null);
  assert.equal(openEndedVault.newAccount?.purposeLabel, 'Beli Barang / Gadget');
  assert.equal(openEndedVault.newAccount?.initialBalance, 1_500_000);

  const newCat = validateAiCopilotResponse(
    {
      intent: 'create_category',
      reply: 'Kategori baru Hobi & Koleksi siap ditambahkan.',
      newCategory: {
        name: 'Hobi & Koleksi',
        category_type: 'expense',
        icon: 'gamepad-2',
        color: '#8B5CF6',
      },
    },
    accounts,
    categories,
    [],
  );
  assert.equal(newCat.intent, 'create_category');
  assert.equal(newCat.requiresConfirmation, true);
  assert.deepEqual(newCat.newCategory, {
    name: 'Hobi & Koleksi',
    categoryType: 'expense',
    icon: 'gamepad-2',
    color: '#8B5CF6',
  });

  // Duplicate category is rejected cleanly
  const dupCat = validateAiCopilotResponse(
    {
      intent: 'create_category',
      reply: 'Tambah Gym & Kesehatan.',
      newCategory: {
        name: 'gym & kesehatan',
        category_type: 'expense',
      },
    },
    accounts,
    categories,
    [],
  );
  assert.equal(dupCat.intent, 'unsupported');
  assert.match(dupCat.reply, /sudah tersedia/i);

  // Investasi & Trading transaction is forced non-operational even if model flags true
  const invTx = validateAiCopilotResponse(
    {
      intent: 'create_transactions',
      reply: 'Catat beli USDT Rp 500.000.',
      transactions: [
        {
          type: 'expense',
          amount: 500_000,
          account_id: 'acc-jago',
          category_id: 'cat-inv',
          is_operational: true,
          note: 'Beli USDT',
          transaction_date: '2026-11-30T10:00:00+07:00',
        },
      ],
    },
    accounts,
    categories,
    [],
    '2026-11-30T12:00:00+07:00',
  );
  assert.equal(invTx.transactions[0].isOperational, false);

  // Richer AI context includes savingsPlacements, totalSavings, categoryBreakdown, categoryBudgets, recurringBills
  const richCtx = buildAiCopilotContext({
    accounts,
    categories,
    transactions: [],
    accountMap: Object.fromEntries(accounts.map((a) => [a.id, a])),
    categoryMap: Object.fromEntries(categories.map((c) => [c.id, c])),
    savingsMeta,
    categoryBudgets: { 'cat-gym': 400_000 },
    recurringBills: [{ name: 'Gym Membership', amount: 350_000, dueDay: 1, accountId: 'acc-jago' }],
    summary: {
      totalBalance: 8_500_000,
      freeCash: 5_000_000,
      lockedPocket: 3_500_000,
      monthlyIncome: 0,
      monthlyExpense: 0,
      operationalExpense: 0,
      nonOperationalExpense: 0,
      dailyAverage: 0,
      safeDailySpend: 0,
      savingsRate: 0,
    },
  });
  assert.equal(richCtx.totalSavings, 3_500_000);
  assert.equal(richCtx.savingsPlacements?.length, 2);
  assert.equal(richCtx.savingsPlacements?.[0].purposeLabel, 'Tabungan Nikah');
  assert.equal(richCtx.savingsPlacements?.[1].mode, 'bebas_target');
  assert.equal(richCtx.categoryBudgets?.length, 1);
  assert.equal(richCtx.recurringBills?.length, 1);

  // UI integration markers check
  const berandaSrc = fs.readFileSync(new URL('../src/pages/BerandaPage.tsx', import.meta.url), 'utf8');
  assert.match(berandaSrc, /Tabunganku &amp; Penempatan/);
  assert.match(berandaSrc, /Pos Pengeluaran &amp; Aktivitas Utama/);
  assert.match(berandaSrc, /Non-Op/);
  assert.doesNotMatch(berandaSrc, /Operasional: \{formatIDR.*truncate/);

  const rekeningSrc = fs.readFileSync(new URL('../src/pages/RekeningPage.tsx', import.meta.url), 'utf8');
  assert.match(rekeningSrc, /\+ Setor/);
  assert.match(rekeningSrc, /Tarik/);

  const prefsSrc = fs.readFileSync(new URL('../src/hooks/usePreferences.ts', import.meta.url), 'utf8');
  assert.match(prefsSrc, /savings_meta/);

  // Mobile-first compact UX overhaul guards
  const layoutSrc = fs.readFileSync(new URL('../src/components/Layout.tsx', import.meta.url), 'utf8');
  assert.match(layoutSrc, /pb-28 md:pb-10/);
  assert.match(layoutSrc, /bottom-\[74px\]/);

  const laporanSrc = fs.readFileSync(new URL('../src/pages/LaporanPage.tsx', import.meta.url), 'utf8');
  assert.match(laporanSrc, /flex-wrap items-center gap-1\.5/);
  assert.match(laporanSrc, /grid grid-cols-2 gap-2/);

  const akunSrc = fs.readFileSync(new URL('../src/pages/AkunPage.tsx', import.meta.url), 'utf8');
  assert.match(akunSrc, /shrink-0 whitespace-nowrap.*categories\.length/s);
  assert.match(akunSrc, /h-9/);

  assert.match(berandaSrc, /grid-cols-2 gap-2/);
  assert.match(berandaSrc, /text-xl sm:text-3xl/);
  assert.match(rekeningSrc, /\+ Rekening/);
  assert.match(rekeningSrc, /\+ Tabungan/);

  // Brand icon assets verification (bright, multi-element PWA/Apple/Favicon icons)
  const iconSvg = fs.readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8');
  assert.doesNotMatch(iconSvg, /#09090B/i);
  assert.match(iconSvg, /radialGradient/i);
  for (const pngFile of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
    const bytes = fs.readFileSync(new URL(`../public/${pngFile}`, import.meta.url));
    assert.ok(bytes.length > 10_000, `${pngFile} should be non-trivial raster artwork`);
    assert.equal(bytes[0], 0x89);
    assert.equal(bytes[1], 0x50);
  }
  assert.match(layoutSrc, /\/icon-192\.png/);
});
