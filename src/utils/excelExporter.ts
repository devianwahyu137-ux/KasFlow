import ExcelJS from 'exceljs';
import {
  ACCOUNT_TYPE_LABELS,
  getLocalDateKey,
  getPocketProgress,
} from '../lib/supabase.ts';
import type { Account, Category, Transaction } from '../types/database.ts';
import { computeReportSummary } from './reportAggregator.ts';

export interface ExportFinancialReportParams {
  transactions: Transaction[];
  allAccounts: Account[];
  allCategories: Category[];
  filterLabel: string;
  accountFilterLabel: string;
  scopeLabel: string;
}

export const IDR_EXCEL_FORMAT = '"Rp "#,##0;-"Rp "#,##0;"Rp 0"';

const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function styleHeaderRow(row: ExcelJS.Row, colCount: number): void {
  row.height = 24;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = row.getCell(c);
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF18181B' },
    };
    cell.font = {
      bold: true,
      color: { argb: 'FFFAFAFA' },
      size: 11,
    };
    cell.alignment = { vertical: 'middle' };
  }
}

function applyCurrencyFormat(row: ExcelJS.Row, colIndices: number[]): void {
  for (const colIdx of colIndices) {
    const cell = row.getCell(colIdx);
    cell.numFmt = IDR_EXCEL_FORMAT;
    cell.alignment = { vertical: 'middle', horizontal: 'right' };
  }
}

function autoFitColumns(sheet: ExcelJS.Worksheet): void {
  const maxCols = sheet.columnCount;
  for (let c = 1; c <= maxCols; c += 1) {
    let maxLen = 10;
    const col = sheet.getColumn(c);
    col.eachCell({ includeEmpty: false }, (cell) => {
      const val = cell.value;
      if (val === null || val === undefined) return;
      let textLen = String(val).length;
      if (typeof val === 'number' && cell.numFmt === IDR_EXCEL_FORMAT) {
        // Reserve room for "Rp 100.000.000" formatting so currency never renders ###.
        textLen = Math.max(textLen + 6, 16);
      }
      if (textLen > maxLen) maxLen = textLen;
    });
    col.width = Math.min(44, maxLen + 4);
  }
}

export async function exportFinancialReportXlsx(
  params: ExportFinancialReportParams,
): Promise<ExcelJS.Workbook> {
  const {
    transactions,
    allAccounts,
    allCategories,
    filterLabel,
    accountFilterLabel,
    scopeLabel,
  } = params;

  const WorkbookCtor =
    ExcelJS.Workbook ??
    (ExcelJS as unknown as { default?: typeof ExcelJS }).default?.Workbook;
  const workbook = new WorkbookCtor();
  workbook.creator = 'KasFlow';
  workbook.created = new Date();

  const summary = computeReportSummary(transactions, allAccounts, allCategories);
  const accountById = new Map<string, Account>();
  for (const acc of allAccounts) accountById.set(acc.id, acc);
  const categoryById = new Map<string, Category>();
  for (const cat of allCategories) categoryById.set(cat.id, cat);

  const exportDateStr = dateTimeFormatter.format(new Date());

  // 1. Sheet: Ringkasan Laporan
  const summarySheet = workbook.addWorksheet('Ringkasan Laporan', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const titleHeader = summarySheet.addRow(['Laporan Keuangan KasFlow', '']);
  styleHeaderRow(titleHeader, 2);

  summarySheet.addRow(['Periode', filterLabel]);
  summarySheet.addRow(['Filter Rekening', accountFilterLabel]);
  summarySheet.addRow(['Cakupan Arus Kas', scopeLabel]);
  summarySheet.addRow(['Tanggal Ekspor', exportDateStr]);
  summarySheet.addRow([]);

  const cashflowHeader = summarySheet.addRow(['Ringkasan Arus Kas', 'Nominal']);
  styleHeaderRow(cashflowHeader, 2);

  const cashflowRows: [string, number][] = [
    ['Total Pemasukan', summary.cashflow.totalIncome],
    ['Total Pengeluaran', summary.cashflow.totalExpense],
    ['Arus Kas Bersih', summary.cashflow.netCashflow],
    ['Total Mutasi Transfer', summary.cashflow.totalTransfer],
  ];
  for (const [label, value] of cashflowRows) {
    const r = summarySheet.addRow([label, value]);
    applyCurrencyFormat(r, [2]);
  }
  summarySheet.addRow([]);

  const accHeader = summarySheet.addRow([
    'Nama Rekening / Pocket',
    'Tipe',
    'Status',
    'Saldo Saat Ini',
    'Pemasukan',
    'Pengeluaran',
    'Transfer Net',
  ]);
  styleHeaderRow(accHeader, 7);

  for (const acc of summary.accountBreakdown) {
    const row = summarySheet.addRow([
      acc.accountName,
      ACCOUNT_TYPE_LABELS[acc.accountType],
      acc.isPocket ? 'Pocket' : 'Utama',
      acc.currentBalance,
      acc.incomeIn,
      acc.expenseOut,
      acc.transferIn - acc.transferOut,
    ]);
    applyCurrencyFormat(row, [4, 5, 6, 7]);
  }
  autoFitColumns(summarySheet);

  // 2. Sheet: Rekap Kategori
  const categorySheet = workbook.addWorksheet('Rekap Kategori', {
    views: [{ state: 'frozen', ySplit: 2 }],
  });

  const secATitle = categorySheet.addRow(['Section A: Pengeluaran per Kategori']);
  secATitle.font = { bold: true, size: 11 };
  const expHeader = categorySheet.addRow([
    'No',
    'Kategori',
    'Jumlah Transaksi',
    'Total Nominal',
    'Persentase (%)',
  ]);
  styleHeaderRow(expHeader, 5);

  summary.expenseByCategory.forEach((item, idx) => {
    const row = categorySheet.addRow([
      idx + 1,
      item.categoryName,
      item.count,
      item.amount,
      item.percentage,
    ]);
    applyCurrencyFormat(row, [4]);
    row.getCell(5).numFmt = '0.0';
  });
  const expTotalRow = categorySheet.addRow([
    '',
    'Total Pengeluaran',
    summary.expenseByCategory.reduce((s, c) => s + c.count, 0),
    summary.cashflow.totalExpense,
    summary.cashflow.totalExpense > 0 ? 100 : 0,
  ]);
  expTotalRow.font = { bold: true };
  applyCurrencyFormat(expTotalRow, [4]);
  expTotalRow.getCell(5).numFmt = '0.0';

  categorySheet.addRow([]);

  const secBTitle = categorySheet.addRow(['Section B: Pemasukan per Kategori']);
  secBTitle.font = { bold: true, size: 11 };
  const incHeader = categorySheet.addRow([
    'No',
    'Kategori',
    'Jumlah Transaksi',
    'Total Nominal',
    'Persentase (%)',
  ]);
  styleHeaderRow(incHeader, 5);

  summary.incomeByCategory.forEach((item, idx) => {
    const row = categorySheet.addRow([
      idx + 1,
      item.categoryName,
      item.count,
      item.amount,
      item.percentage,
    ]);
    applyCurrencyFormat(row, [4]);
    row.getCell(5).numFmt = '0.0';
  });
  const incTotalRow = categorySheet.addRow([
    '',
    'Total Pemasukan',
    summary.incomeByCategory.reduce((s, c) => s + c.count, 0),
    summary.cashflow.totalIncome,
    summary.cashflow.totalIncome > 0 ? 100 : 0,
  ]);
  incTotalRow.font = { bold: true };
  applyCurrencyFormat(incTotalRow, [4]);
  incTotalRow.getCell(5).numFmt = '0.0';
  autoFitColumns(categorySheet);

  // 3. Sheet: Target & Pocket
  const pocketSheet = workbook.addWorksheet('Target & Pocket', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const pocketHeader = pocketSheet.addRow([
    'Nama Pocket',
    'Rekening Induk',
    'Jenis Target',
    'Saldo Terkumpul',
    'Nominal Target',
    'Progres (%)',
    'Sisa Kekurangan',
  ]);
  styleHeaderRow(pocketHeader, 7);

  const activePockets = allAccounts.filter(
    (a) => !a.is_archived && a.parent_account_id !== null,
  );
  for (const pocket of activePockets) {
    const balance = Number(pocket.balance) || 0;
    const target = Number(pocket.target_amount) || 0;
    const { percent, remaining } = getPocketProgress(balance, target);
    const parentName = pocket.parent_account_id
      ? (accountById.get(pocket.parent_account_id)?.name ?? '-')
      : '-';

    const row = pocketSheet.addRow([
      pocket.name,
      parentName,
      pocket.pocket_type === 'routine' ? 'Rutin' : 'Akumulasi',
      balance,
      target,
      percent,
      remaining,
    ]);
    applyCurrencyFormat(row, [4, 5, 7]);
    row.getCell(6).numFmt = '0';
  }
  autoFitColumns(pocketSheet);

  // 4. Sheet: Log Transaksi
  const logSheet = workbook.addWorksheet('Log Transaksi', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const logHeader = logSheet.addRow([
    'Tanggal & Waktu',
    'Tipe',
    'Kategori',
    'Dari Rekening',
    'Ke Rekening',
    'Nominal',
    'Cakupan',
    'Sumber',
    'Catatan',
  ]);
  styleHeaderRow(logHeader, 9);

  for (const tx of transactions) {
    const typeLabel =
      tx.type === 'income'
        ? 'Pemasukan'
        : tx.type === 'expense'
          ? 'Pengeluaran'
          : 'Transfer';
    const categoryName = tx.category_id
      ? (categoryById.get(tx.category_id)?.name ?? 'Tanpa Kategori')
      : tx.type === 'transfer'
        ? 'Transfer'
        : 'Tanpa Kategori';
    const fromName = accountById.get(tx.account_id)?.name ?? '-';
    const toName = tx.to_account_id ? (accountById.get(tx.to_account_id)?.name ?? '-') : '-';

    const row = logSheet.addRow([
      dateTimeFormatter.format(new Date(tx.transaction_date)),
      typeLabel,
      categoryName,
      fromName,
      toName,
      Number(tx.amount) || 0,
      tx.is_operational ? 'Operasional' : 'Non-Operasional',
      tx.source === 'telegram' ? 'Telegram' : 'Web',
      tx.note ?? '',
    ]);
    applyCurrencyFormat(row, [6]);
  }
  autoFitColumns(logSheet);

  if (typeof document !== 'undefined') {
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `KasFlow_Laporan_${getLocalDateKey(new Date())}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return workbook;
}
