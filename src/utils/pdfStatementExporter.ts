import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  formatIDR,
  getLocalDateKey,
  getPocketProgress,
  resolveSavingsPurposeDefaults,
  type SavingsPurposeMeta,
} from '../lib/supabase.ts';
import type { Account } from '../types/database.ts';
import type { BankStatementLedger, ReportSummary } from './reportAggregator.ts';

export interface ExportBankStatementPdfParams {
  statement: BankStatementLedger;
  summary: ReportSummary;
  pockets: Account[];
  allAccounts?: Account[];
  savingsMeta?: Record<string, SavingsPurposeMeta>;
  ownerName: string;
  periodLabel: string;
  accountLabel: string;
  scopeLabel: string;
  isFilteredView?: boolean;
}

const printedAtFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function pdfIDR(amount: number): string {
  return formatIDR(amount).replace(/\u00a0/g, ' ');
}

function getLastTableY(doc: jsPDF, fallbackY: number): number {
  const extended = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return extended.lastAutoTable?.finalY ?? fallbackY;
}

export async function exportBankStatementPdf(
  params: ExportBankStatementPdfParams,
): Promise<jsPDF> {
  const {
    statement,
    summary,
    pockets,
    allAccounts = [],
    savingsMeta = {},
    ownerName,
    periodLabel,
    accountLabel,
    scopeLabel,
    isFilteredView = false,
  } = params;

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;

  // Top emerald accent bar
  doc.setFillColor(5, 150, 105);
  doc.rect(0, 0, pageWidth, 3, 'F');

  // Kop Laporan (Compact Header so 15-25 rows stay on Page 1)
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('KASFLOW E-STATEMENT', marginX, 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text('Laporan Mutasi & Rekapitulasi Keuangan Pribadi', marginX, 16.5);

  const metaLines = [
    `Pemilik: ${ownerName}`,
    `Periode: ${periodLabel}`,
    `Rekening: ${accountLabel} · Cakupan: ${scopeLabel}`,
    `Dicetak: ${printedAtFormatter.format(new Date())}`,
  ];
  doc.setFontSize(7.4);
  let metaY = 9.5;
  for (const line of metaLines) {
    doc.text(line, pageWidth - marginX, metaY, { align: 'right' });
    metaY += 3.8;
  }

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(marginX, 26.5, pageWidth - marginX, 26.5);

  // 5-Metric Executive Summary Strip
  const openingLabel =
    scopeLabel !== 'Semua' || isFilteredView ? 'Akumulasi Awal Filter' : 'Saldo Awal Periode';
  const metrics = [
    { label: openingLabel, value: pdfIDR(statement.openingBalance), color: [15, 23, 42] as const },
    { label: 'Total Kredit (Masuk)', value: pdfIDR(statement.totalCredit), color: [5, 150, 105] as const },
    { label: 'Total Debit (Keluar)', value: pdfIDR(statement.totalDebit), color: [225, 29, 72] as const },
    {
      label: 'Mutasi Internal',
      value: pdfIDR(statement.internalTransferVolume),
      color: [217, 119, 6] as const,
    },
    { label: 'Saldo Akhir Periode', value: pdfIDR(statement.closingBalance), color: [15, 23, 42] as const },
  ];

  const boxY = 29;
  const boxH = 13.5;
  const boxW = contentWidth / 5;

  metrics.forEach((m, idx) => {
    const x = marginX + idx * boxW;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(x, boxY, boxW, boxH, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.4);
    doc.setTextColor(100, 116, 139);
    doc.text(m.label, x + 2.2, boxY + 4.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(m.color[0], m.color[1], m.color[2]);
    doc.text(m.value, x + 2.2, boxY + 10.5, { maxWidth: boxW - 4.4 });
  });

  // Operational vs Non-Operational & Savings Rate Sub-Strip
  const opBarY = 44;
  const opBarH = 6.5;
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(226, 232, 240);
  doc.rect(marginX, opBarY, contentWidth, opBarH, 'FD');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.1);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Pengeluaran Operasional: ${pdfIDR(summary.cashflow.operationalExpense)}`,
    marginX + 2.5,
    opBarY + 4.3,
  );
  doc.text(
    `Pengeluaran Non-Operasional: ${pdfIDR(summary.cashflow.nonOperationalExpense)}`,
    marginX + contentWidth * 0.39,
    opBarY + 4.3,
  );
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Rasio Tabungan: ${summary.cashflow.savingsRate}%`,
    pageWidth - marginX - 2.5,
    opBarY + 4.3,
    { align: 'right' },
  );

  // Section 1: Rincian Mutasi Transaksi (Single-Line Compact Rows)
  let cursorY = 56;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(15, 23, 42);
  doc.text('1. Rincian Mutasi Transaksi', marginX, cursorY);

  const ledgerBody =
    statement.rows.length > 0
      ? statement.rows.map((row) => {
          const compactDate = row.time ? `${row.date} · ${row.time}` : row.date;
          const isTransferNoteCustom =
            row.description &&
            row.description !== 'Mutasi Internal' &&
            row.description !== 'Transfer';
          const detailText = row.isInternalTransfer
            ? isTransferNoteCustom
              ? `Transfer: ${row.accountLabel} · ${row.description}`
              : `Transfer: ${row.accountLabel}`
            : row.description !== row.categoryName
              ? `${row.categoryName} · ${row.description}`
              : row.categoryName;

          return [
            compactDate,
            detailText,
            row.isInternalTransfer ? 'Mutasi Internal' : row.accountLabel,
            row.isInternalTransfer
              ? `(${pdfIDR(row.amount)})`
              : row.debit > 0
                ? pdfIDR(row.debit)
                : '-',
            row.isInternalTransfer ? '-' : row.credit > 0 ? pdfIDR(row.credit) : '-',
            pdfIDR(row.runningBalance),
          ];
        })
      : [['-', 'Tidak ada mutasi transaksi pada periode ini', '-', '-', '-', pdfIDR(statement.closingBalance)]];

  autoTable(doc, {
    startY: cursorY + 2.2,
    margin: { left: marginX, right: marginX, bottom: 15 },
    showHead: 'everyPage',
    head: [['Tanggal', 'Keterangan & Kategori', 'Rekening', 'Debit (Keluar)', 'Kredit (Masuk)', 'Saldo Berjalan']],
    body: ledgerBody,
    styles: {
      font: 'helvetica',
      fontSize: 6.9,
      textColor: [15, 23, 42],
      cellPadding: { top: 1.25, right: 1.6, bottom: 1.25, left: 1.6 },
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      valign: 'middle',
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [250, 250, 250],
      fontStyle: 'bold',
      fontSize: 7,
      cellPadding: { top: 1.6, right: 1.6, bottom: 1.6, left: 1.6 },
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 28 },
      1: { cellWidth: 52 },
      2: { cellWidth: 30 },
      3: { cellWidth: 23.5, halign: 'right' },
      4: { cellWidth: 23.5, halign: 'right' },
      5: { cellWidth: 25, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const text = String(data.cell.raw ?? '');
      if (data.column.index === 3 && text !== '-') {
        // Parenthesized internal transfer amounts stay muted slate instead of red debit.
        data.cell.styles.textColor = text.startsWith('(') ? [100, 116, 139] : [225, 29, 72];
      } else if (data.column.index === 4 && text !== '-') {
        data.cell.styles.textColor = [5, 150, 105];
      } else if (data.column.index === 2 && text === 'Mutasi Internal') {
        data.cell.styles.textColor = [100, 116, 139];
      }
    },
  });

  // Section 2: Rekapitulasi Pengeluaran & Pemasukan per Kategori
  cursorY = getLastTableY(doc, cursorY + 14) + 5.5;
  if (cursorY > pageHeight - 28) {
    doc.addPage();
    cursorY = 16;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(15, 23, 42);
  doc.text('2. Rekapitulasi Pengeluaran & Pemasukan per Kategori', marginX, cursorY);

  const categoryRows = [
    ...summary.expenseByCategory.map((item) => [
      item.categoryName,
      'Pengeluaran',
      `${item.count}x`,
      pdfIDR(item.amount),
      `${item.percentage}%`,
    ]),
    ...summary.incomeByCategory.map((item) => [
      item.categoryName,
      'Pemasukan',
      `${item.count}x`,
      pdfIDR(item.amount),
      `${item.percentage}%`,
    ]),
  ];

  autoTable(doc, {
    startY: cursorY + 2.2,
    margin: { left: marginX, right: marginX, bottom: 15 },
    showHead: 'everyPage',
    head: [['Kategori', 'Tipe', 'Frekuensi', 'Total Nominal', 'Porsi (%)']],
    body:
      categoryRows.length > 0
        ? categoryRows
        : [['Belum ada data kategori pada filter ini', '-', '-', '-', '-']],
    styles: {
      font: 'helvetica',
      fontSize: 6.9,
      textColor: [15, 23, 42],
      cellPadding: { top: 1.25, right: 1.6, bottom: 1.25, left: 1.6 },
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 7,
      cellPadding: { top: 1.5, right: 1.6, bottom: 1.5, left: 1.6 },
    },
    columnStyles: {
      0: { cellWidth: 74 },
      1: { cellWidth: 26 },
      2: { cellWidth: 20, halign: 'right' },
      3: { cellWidth: 40, halign: 'right' },
      4: { cellWidth: 22, halign: 'right' },
    },
  });

  // Section 3: Status Target & Pocket Aktif
  const activePockets = pockets.filter((p) => !p.is_archived);
  if (activePockets.length > 0) {
    cursorY = getLastTableY(doc, cursorY + 14) + 5.5;
    if (cursorY > pageHeight - 28) {
      doc.addPage();
      cursorY = 16;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(15, 23, 42);
    doc.text('3. Status Target & Pocket Aktif', marginX, cursorY);

    const parentNameMap = new Map<string, string>();
    for (const acc of summary.accountBreakdown) parentNameMap.set(acc.accountId, acc.accountName);
    for (const acc of allAccounts) parentNameMap.set(acc.id, acc.name);

    const pocketBody = activePockets.map((p) => {
      const bal = Number(p.balance) || 0;
      const target = Number(p.target_amount) || 0;
      const isGoalMode = target > 0;
      const { percent } = getPocketProgress(bal, target);
      const parentName = p.parent_account_id ? (parentNameMap.get(p.parent_account_id) ?? '-') : '-';
      const purposeLabel =
        savingsMeta[p.id]?.purposeLabel?.trim() ||
        (p.pocket_type === 'routine'
          ? 'Alokasi Rutin'
          : resolveSavingsPurposeDefaults(p.name).purposeLabel);
      const modeLabel = isGoalMode ? 'Berbasis Target' : 'Bebas Target';
      return [
        p.name,
        parentName,
        purposeLabel,
        modeLabel,
        pdfIDR(bal),
        isGoalMode ? pdfIDR(target) : '-',
        isGoalMode ? `${percent}%` : '-',
      ];
    });

    autoTable(doc, {
      startY: cursorY + 2.2,
      margin: { left: marginX, right: marginX, bottom: 15 },
      showHead: 'everyPage',
      head: [['Nama Tabungan', 'Rekening Induk', 'Jenis / Tujuan', 'Mode', 'Terkumpul', 'Target', 'Progres (%)']],
      body: pocketBody,
      styles: {
        font: 'helvetica',
        fontSize: 6.7,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.25, right: 1.5, bottom: 1.25, left: 1.5 },
        lineColor: [226, 232, 240],
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 6.8,
        cellPadding: { top: 1.5, right: 1.5, bottom: 1.5, left: 1.5 },
      },
      columnStyles: {
        0: { cellWidth: 36 },
        1: { cellWidth: 26 },
        2: { cellWidth: 30 },
        3: { cellWidth: 22 },
        4: { cellWidth: 24, halign: 'right' },
        5: { cellWidth: 24, halign: 'right' },
        6: { cellWidth: 20, halign: 'right' },
      },
    });
  }

  // Footer on Every Page
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 11.5, pageWidth - marginX, pageHeight - 11.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text('Dokumen dihasilkan otomatis oleh KasFlow', marginX, pageHeight - 7);
    doc.text(`Halaman ${page} dari ${totalPages}`, pageWidth - marginX, pageHeight - 7, {
      align: 'right',
    });
  }

  if (typeof document !== 'undefined') {
    doc.save(`KasFlow_EStatement_${getLocalDateKey(new Date())}.pdf`);
  }

  return doc;
}
