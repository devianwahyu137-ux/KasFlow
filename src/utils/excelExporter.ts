import ExcelJS from 'exceljs';
import {
  ACCOUNT_TYPE_LABELS,
  getLocalDateKey,
  getPocketProgress,
  resolveSavingsPurposeDefaults,
  type SavingsPurposeMeta,
} from '../lib/supabase.ts';
import type { Account, Category, Transaction } from '../types/database.ts';
import { computeReportSummary, isBalanceAdjustmentTx } from './reportAggregator.ts';

export interface ExportFinancialReportParams {
  transactions: Transaction[];
  allAccounts: Account[];
  allCategories: Category[];
  savingsMeta?: Record<string, SavingsPurposeMeta>;
  filterLabel: string;
  accountFilterLabel: string;
  scopeLabel: string;
}

export const IDR_EXCEL_FORMAT = '"Rp "#,##0;-"Rp "#,##0;"Rp 0"';
export const PCT_EXCEL_FORMAT = '0.0%';

const THIN_GRID_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
};

const ZEBRA_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const TOTAL_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F5F9' },
};

const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function extractDisplayLength(value: ExcelJS.CellValue, numFmt?: string): number {
  if (value === null || value === undefined) return 0;
  let resolved: unknown = value;
  if (typeof value === 'object' && 'result' in value) {
    resolved = value.result;
  }
  if (resolved === null || resolved === undefined) return 14;
  if (typeof resolved === 'number' && numFmt === IDR_EXCEL_FORMAT) {
    return Math.max(String(Math.round(resolved)).length + 8, 20);
  }
  if (typeof resolved === 'number' && numFmt === PCT_EXCEL_FORMAT) {
    return 10;
  }
  return String(resolved).length;
}

function styleHeaderRow(row: ExcelJS.Row, colCount: number, rightCols: number[] = []): void {
  row.height = 24;
  const rightSet = new Set(rightCols);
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
      size: 10.5,
    };
    cell.border = THIN_GRID_BORDER;
    cell.alignment = {
      vertical: 'middle',
      horizontal: rightSet.has(c) ? 'right' : 'left',
    };
  }
}

function styleDataRow(
  row: ExcelJS.Row,
  colCount: number,
  options: {
    currencyCols?: number[];
    percentCols?: number[];
    numericCols?: number[];
    zebra?: boolean;
    bold?: boolean;
    totalRow?: boolean;
  } = {},
): void {
  const {
    currencyCols = [],
    percentCols = [],
    numericCols = [],
    zebra = false,
    bold = false,
    totalRow = false,
  } = options;
  const currencySet = new Set(currencyCols);
  const percentSet = new Set(percentCols);
  const rightSet = new Set([...currencyCols, ...percentCols, ...numericCols]);

  row.height = totalRow ? 22 : 20;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = row.getCell(c);
    cell.border = THIN_GRID_BORDER;
    if (totalRow) {
      cell.fill = TOTAL_FILL;
    } else if (zebra) {
      cell.fill = ZEBRA_FILL;
    }
    if (bold || totalRow) {
      cell.font = { ...(cell.font ?? {}), bold: true };
    }
    if (currencySet.has(c)) {
      cell.numFmt = IDR_EXCEL_FORMAT;
    } else if (percentSet.has(c)) {
      cell.numFmt = PCT_EXCEL_FORMAT;
    }
    cell.alignment = {
      vertical: 'middle',
      horizontal: rightSet.has(c) ? 'right' : 'left',
    };
  }
}

function applyColumnWidths(sheet: ExcelJS.Worksheet, minWidths: number[]): void {
  const totalCols = Math.max(9, sheet.columnCount, minWidths.length);
  for (let c = 1; c <= totalCols; c += 1) {
    let maxLen = minWidths[c - 1] ?? 16;
    const col = sheet.getColumn(c);
    col.eachCell({ includeEmpty: false }, (cell) => {
      if (cell.isMerged && cell.master !== cell) return;
      const len = extractDisplayLength(cell.value, cell.numFmt);
      if (len + 4 > maxLen) maxLen = len + 4;
    });
    col.width = Math.min(48, Math.max(minWidths[c - 1] ?? 16, maxLen));
  }
}

export async function exportFinancialReportXlsx(
  params: ExportFinancialReportParams,
): Promise<ExcelJS.Workbook> {
  const {
    transactions,
    allAccounts,
    allCategories,
    savingsMeta = {},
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
  const lastLogRow = Math.max(2, transactions.length + 1);
  const logTypeRange = `'Log Transaksi'!$B$2:$B$${lastLogRow}`;
  const logFromRange = `'Log Transaksi'!$D$2:$D$${lastLogRow}`;
  const logToRange = `'Log Transaksi'!$E$2:$E$${lastLogRow}`;
  const logAmtRange = `'Log Transaksi'!$F$2:$F$${lastLogRow}`;
  const logScopeRange = `'Log Transaksi'!$G$2:$G$${lastLogRow}`;

  // 1. Sheet: Ringkasan Laporan (no freeze panes across stacked multi-section layout)
  const summarySheet = workbook.addWorksheet('Ringkasan Laporan');
  const titleHeader = summarySheet.addRow(['Laporan Keuangan KasFlow', '', '', '', '', '', '']);
  summarySheet.mergeCells('A1:G1');
  styleHeaderRow(titleHeader, 7);

  const metaRows: [string, string][] = [
    ['Periode', filterLabel],
    ['Filter Rekening', accountFilterLabel],
    ['Cakupan Arus Kas', scopeLabel],
    ['Tanggal Ekspor', exportDateStr],
  ];
  metaRows.forEach(([label, val], idx) => {
    const r = summarySheet.addRow([label, val]);
    styleDataRow(r, 2, { zebra: idx % 2 === 1 });
    r.getCell(1).font = { bold: true };
  });
  summarySheet.addRow([]);

  const cashflowHeader = summarySheet.addRow(['Ringkasan Arus Kas', 'Nominal']);
  styleHeaderRow(cashflowHeader, 2, [2]);

  // Row 8: Total Pemasukan (B8)
  const rIncome = summarySheet.addRow([
    'Total Pemasukan',
    {
      formula: `SUMIF(${logTypeRange},"Pemasukan",${logAmtRange})`,
      result: summary.cashflow.totalIncome,
    },
  ]);
  styleDataRow(rIncome, 2, { currencyCols: [2] });

  // Row 9: Total Pengeluaran (B9)
  const rExpense = summarySheet.addRow([
    'Total Pengeluaran',
    {
      formula: `SUMIF(${logTypeRange},"Pengeluaran",${logAmtRange})`,
      result: summary.cashflow.totalExpense,
    },
  ]);
  styleDataRow(rExpense, 2, { currencyCols: [2], zebra: true });

  // Row 10: Arus Kas Bersih (=B8-B9)
  const rNet = summarySheet.addRow([
    'Arus Kas Bersih',
    {
      formula: 'B8-B9',
      result: summary.cashflow.netCashflow,
    },
  ]);
  styleDataRow(rNet, 2, { currencyCols: [2], bold: true });

  // Row 11: Total Mutasi Transfer
  const rTransfer = summarySheet.addRow([
    'Total Mutasi Transfer',
    {
      formula: `SUMIF(${logTypeRange},"Transfer",${logAmtRange})`,
      result: summary.cashflow.totalTransfer,
    },
  ]);
  styleDataRow(rTransfer, 2, { currencyCols: [2], zebra: true });
  summarySheet.addRow([]);

  // Row 13..18: Rincian Operasional vs Non-Operasional
  const opHeader = summarySheet.addRow(['Rincian Operasional vs Non-Operasional', 'Nilai']);
  styleHeaderRow(opHeader, 2, [2]);

  const rOpInc = summarySheet.addRow([
    'Pemasukan Operasional',
    {
      formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pemasukan",${logScopeRange},"Operasional")`,
      result: summary.cashflow.operationalIncome,
    },
  ]);
  styleDataRow(rOpInc, 2, { currencyCols: [2] });

  const rNonOpInc = summarySheet.addRow([
    'Pemasukan Non-Operasional',
    {
      formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pemasukan",${logScopeRange},"Non-Operasional")`,
      result: summary.cashflow.nonOperationalIncome,
    },
  ]);
  styleDataRow(rNonOpInc, 2, { currencyCols: [2], zebra: true });

  const rOpExp = summarySheet.addRow([
    'Pengeluaran Operasional',
    {
      formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pengeluaran",${logScopeRange},"Operasional")`,
      result: summary.cashflow.operationalExpense,
    },
  ]);
  styleDataRow(rOpExp, 2, { currencyCols: [2] });

  const rNonOpExp = summarySheet.addRow([
    'Pengeluaran Non-Operasional',
    {
      formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pengeluaran",${logScopeRange},"Non-Operasional")`,
      result: summary.cashflow.nonOperationalExpense,
    },
  ]);
  styleDataRow(rNonOpExp, 2, { currencyCols: [2], zebra: true });

  const rawSavingsRatio =
    summary.cashflow.totalIncome > 0
      ? summary.cashflow.netCashflow / summary.cashflow.totalIncome
      : 0;
  const rSavings = summarySheet.addRow([
    'Rasio Tabungan (%)',
    {
      formula: 'IF(B8>0,(B8-B9)/B8,0)',
      result: rawSavingsRatio,
    },
  ]);
  styleDataRow(rSavings, 2, { percentCols: [2], bold: true });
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
  styleHeaderRow(accHeader, 7, [4, 5, 6, 7]);

  if (summary.accountBreakdown.length > 0) {
    const accStartRow = accHeader.number + 1;
    summary.accountBreakdown.forEach((acc, idx) => {
      const rNum = accStartRow + idx;
      const row = summarySheet.addRow([
        acc.accountName,
        ACCOUNT_TYPE_LABELS[acc.accountType],
        acc.isPocket ? 'Pocket' : 'Utama',
        acc.currentBalance,
        {
          formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pemasukan",${logFromRange},A${rNum})`,
          result: acc.incomeIn,
        },
        {
          formula: `SUMIFS(${logAmtRange},${logTypeRange},"Pengeluaran",${logFromRange},A${rNum})`,
          result: acc.expenseOut,
        },
        {
          formula: `SUMIFS(${logAmtRange},${logTypeRange},"Transfer",${logToRange},A${rNum})-SUMIFS(${logAmtRange},${logTypeRange},"Transfer",${logFromRange},A${rNum})`,
          result: acc.transferIn - acc.transferOut,
        },
      ]);
      styleDataRow(row, 7, { currencyCols: [4, 5, 6, 7], zebra: idx % 2 === 1 });
    });
    const accEndRow = accStartRow + summary.accountBreakdown.length - 1;
    const totalAccRow = summarySheet.addRow([
      'Total Rekening & Pocket',
      '',
      '',
      {
        formula: `SUM(D${accStartRow}:D${accEndRow})`,
        result: summary.accountBreakdown.reduce((s, a) => s + a.currentBalance, 0),
      },
      {
        formula: `SUM(E${accStartRow}:E${accEndRow})`,
        result: summary.accountBreakdown.reduce((s, a) => s + a.incomeIn, 0),
      },
      {
        formula: `SUM(F${accStartRow}:F${accEndRow})`,
        result: summary.accountBreakdown.reduce((s, a) => s + a.expenseOut, 0),
      },
      {
        formula: `SUM(G${accStartRow}:G${accEndRow})`,
        result: summary.accountBreakdown.reduce((s, a) => s + (a.transferIn - a.transferOut), 0),
      },
    ]);
    styleDataRow(totalAccRow, 7, { currencyCols: [4, 5, 6, 7], totalRow: true });
  }
  applyColumnWidths(summarySheet, [36, 24, 16, 22, 22, 22, 22, 16, 16]);

  // 2. Sheet: Rekap Kategori (no freeze panes across Section A & Section B)
  const categorySheet = workbook.addWorksheet('Rekap Kategori');

  function appendCategorySection(
    title: string,
    totalLabel: string,
    emptyLabel: string,
    items: typeof summary.expenseByCategory,
    sectionTotal: number,
  ): void {
    const secTitle = categorySheet.addRow([title]);
    secTitle.font = { bold: true, size: 11 };
    const header = categorySheet.addRow([
      'No',
      'Kategori',
      'Jumlah Transaksi',
      'Total Nominal',
      'Persentase (%)',
    ]);
    styleHeaderRow(header, 5, [3, 4, 5]);

    const dataStart = header.number + 1;
    if (items.length === 0) {
      const emptyRow = categorySheet.addRow([emptyLabel, '', '', '', '']);
      categorySheet.mergeCells(`A${emptyRow.number}:E${emptyRow.number}`);
      styleDataRow(emptyRow, 5);
      emptyRow.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
      const zeroTotal = categorySheet.addRow(['', totalLabel, 0, 0, 0]);
      styleDataRow(zeroTotal, 5, {
        numericCols: [3],
        currencyCols: [4],
        percentCols: [5],
        totalRow: true,
      });
      return;
    }

    const dataEnd = dataStart + items.length - 1;
    const totalRowIdx = dataEnd + 1;
    items.forEach((item, idx) => {
      const rNum = dataStart + idx;
      const ratio = sectionTotal > 0 ? item.amount / sectionTotal : 0;
      const row = categorySheet.addRow([
        idx + 1,
        item.categoryName,
        item.count,
        item.amount,
        {
          formula: `IF($D$${totalRowIdx}>0,D${rNum}/$D$${totalRowIdx},0)`,
          result: ratio,
        },
      ]);
      styleDataRow(row, 5, {
        numericCols: [3],
        currencyCols: [4],
        percentCols: [5],
        zebra: idx % 2 === 1,
      });
    });

    const totalRow = categorySheet.addRow([
      '',
      totalLabel,
      {
        formula: `SUM(C${dataStart}:C${dataEnd})`,
        result: items.reduce((s, c) => s + c.count, 0),
      },
      {
        formula: `SUM(D${dataStart}:D${dataEnd})`,
        result: sectionTotal,
      },
      {
        formula: `IF(D${totalRowIdx}>0,SUM(E${dataStart}:E${dataEnd}),0)`,
        result: sectionTotal > 0 ? 1 : 0,
      },
    ]);
    styleDataRow(totalRow, 5, {
      numericCols: [3],
      currencyCols: [4],
      percentCols: [5],
      totalRow: true,
    });
  }

  appendCategorySection(
    'Section A: Pengeluaran per Kategori',
    'Total Pengeluaran',
    'Belum ada data pengeluaran pada periode ini',
    summary.expenseByCategory,
    summary.cashflow.totalExpense,
  );
  categorySheet.addRow([]);
  appendCategorySection(
    'Section B: Pemasukan per Kategori',
    'Total Pemasukan',
    'Belum ada data pemasukan pada periode ini',
    summary.incomeByCategory,
    summary.cashflow.totalIncome,
  );
  applyColumnWidths(categorySheet, [10, 30, 20, 22, 18, 16, 16, 16, 16]);

  // 3. Sheet: Target & Pocket
  const pocketSheet = workbook.addWorksheet('Target & Pocket', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  const pocketHeader = pocketSheet.addRow([
    'Nama Tabungan / Pocket',
    'Rekening Induk',
    'Jenis / Tujuan',
    'Mode',
    'Saldo Terkumpul',
    'Nominal Target',
    'Progres (%)',
    'Sisa Kekurangan',
  ]);
  styleHeaderRow(pocketHeader, 8, [5, 6, 7, 8]);

  const activePockets = allAccounts.filter(
    (a) => !a.is_archived && a.parent_account_id !== null,
  );
  if (activePockets.length === 0) {
    const emptyPocketRow = pocketSheet.addRow(['Belum ada tabungan atau pocket aktif yang dibuat']);
    pocketSheet.mergeCells(`A${emptyPocketRow.number}:H${emptyPocketRow.number}`);
    styleDataRow(emptyPocketRow, 8);
    emptyPocketRow.getCell(1).font = { italic: true, color: { argb: 'FF64748B' } };
  } else {
    activePockets.forEach((pocket, idx) => {
      const balance = Number(pocket.balance) || 0;
      const target = Number(pocket.target_amount) || 0;
      const isGoalMode = target > 0;
      const { percent, remaining } = getPocketProgress(balance, target);
      const parentName = pocket.parent_account_id
        ? (accountById.get(pocket.parent_account_id)?.name ?? '-')
        : '-';
      const meta = savingsMeta[pocket.id];
      const purposeLabel =
        meta?.purposeLabel?.trim() ||
        (pocket.pocket_type === 'routine'
          ? 'Alokasi Rutin'
          : resolveSavingsPurposeDefaults(pocket.name).purposeLabel);
      const modeLabel = isGoalMode ? 'Berbasis Target' : 'Bebas Target';

      const row = pocketSheet.addRow([
        pocket.name,
        parentName,
        purposeLabel,
        modeLabel,
        balance,
        isGoalMode ? target : '-',
        isGoalMode ? percent : '-',
        isGoalMode ? remaining : '-',
      ]);
      styleDataRow(row, 8, {
        currencyCols: isGoalMode ? [5, 6, 8] : [5],
        numericCols: isGoalMode ? [7] : [],
        zebra: idx % 2 === 1,
      });
      if (isGoalMode) {
        row.getCell(7).numFmt = '0';
      } else {
        for (const colIdx of [6, 7, 8]) {
          row.getCell(colIdx).alignment = { vertical: 'middle', horizontal: 'right' };
        }
      }
    });
  }
  applyColumnWidths(pocketSheet, [26, 20, 24, 18, 20, 20, 14, 20, 16]);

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
  styleHeaderRow(logHeader, 9, [6]);

  transactions.forEach((tx, idx) => {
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
        : isBalanceAdjustmentTx(tx)
          ? 'Penyesuaian Saldo'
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
    styleDataRow(row, 9, { currencyCols: [6], zebra: idx % 2 === 1 });
  });
  applyColumnWidths(logSheet, [22, 16, 24, 20, 20, 22, 18, 14, 28]);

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
