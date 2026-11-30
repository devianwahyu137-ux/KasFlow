import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatIDR, getLocalDateKey, getPocketProgress } from '../lib/supabase.ts';
import type { Account } from '../types/database.ts';
import type { BankStatementLedger, ReportSummary } from './reportAggregator.ts';

export interface ExportBankStatementPdfParams {
  statement: BankStatementLedger;
  summary: ReportSummary;
  pockets: Account[];
  allAccounts?: Account[];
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
  doc.rect(0, 0, pageWidth, 3.5, 'F');

  // Kop Laporan (Left Brand + Right Metadata)
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('KASFLOW E-STATEMENT', marginX, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Laporan Mutasi & Rekapitulasi Keuangan Pribadi', marginX, 19.5);

  const metaLines = [
    `Pemilik: ${ownerName}`,
    `Periode: ${periodLabel}`,
    `Rekening: ${accountLabel}`,
    `Cakupan: ${scopeLabel}`,
    `Dicetak: ${printedAtFormatter.format(new Date())}`,
  ];
  doc.setFontSize(7.8);
  let metaY = 10.5;
  for (const line of metaLines) {
    doc.text(line, pageWidth - marginX, metaY, { align: 'right' });
    metaY += 4.2;
  }

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(marginX, 32, pageWidth - marginX, 32);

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

  const boxY = 36;
  const boxH = 16;
  const boxW = contentWidth / 5;

  metrics.forEach((m, idx) => {
    const x = marginX + idx * boxW;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.rect(x, boxY, boxW, boxH, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(100, 116, 139);
    doc.text(m.label, x + 2.5, boxY + 5.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(m.color[0], m.color[1], m.color[2]);
    doc.text(m.value, x + 2.5, boxY + 12.2, { maxWidth: boxW - 4.5 });
  });

  // Section 1: Rincian Mutasi Transaksi
  let cursorY = 60;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('1. Rincian Mutasi Transaksi', marginX, cursorY);

  const ledgerBody =
    statement.rows.length > 0
      ? statement.rows.map((row) => {
          const detailText = row.isInternalTransfer
            ? `${row.description}\n(Mutasi Internal: ${pdfIDR(row.amount)})`
            : row.description !== row.categoryName
              ? `${row.description}\n${row.categoryName}`
              : row.categoryName;

          return [
            `${row.date}\n${row.time}`,
            detailText,
            row.accountLabel,
            row.debit > 0 ? pdfIDR(row.debit) : '-',
            row.credit > 0 ? pdfIDR(row.credit) : '-',
            pdfIDR(row.runningBalance),
          ];
        })
      : [['-', 'Tidak ada mutasi transaksi pada periode ini', '-', '-', '-', pdfIDR(statement.closingBalance)]];

  autoTable(doc, {
    startY: cursorY + 3,
    margin: { left: marginX, right: marginX, bottom: 18 },
    showHead: 'everyPage',
    head: [['Tanggal', 'Keterangan & Kategori', 'Rekening', 'Debit (Keluar)', 'Kredit (Masuk)', 'Saldo Berjalan']],
    body: ledgerBody,
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      textColor: [15, 23, 42],
      cellPadding: 2.2,
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
      valign: 'middle',
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [250, 250, 250],
      fontStyle: 'bold',
      fontSize: 7.5,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 23 },
      1: { cellWidth: 50 },
      2: { cellWidth: 33 },
      3: { cellWidth: 25, halign: 'right' },
      4: { cellWidth: 25, halign: 'right' },
      5: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
    },
    didParseCell: (data) => {
      if (data.section !== 'body') return;
      const text = String(data.cell.raw ?? '');
      if (data.column.index === 3 && text !== '-') {
        data.cell.styles.textColor = [225, 29, 72];
      } else if (data.column.index === 4 && text !== '-') {
        data.cell.styles.textColor = [5, 150, 105];
      }
    },
  });

  // Section 2: Rekapitulasi Pengeluaran & Pemasukan per Kategori
  cursorY = getLastTableY(doc, cursorY + 20) + 9;
  if (cursorY > pageHeight - 36) {
    doc.addPage();
    cursorY = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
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
    startY: cursorY + 3,
    margin: { left: marginX, right: marginX, bottom: 18 },
    showHead: 'everyPage',
    head: [['Kategori', 'Tipe', 'Frekuensi', 'Total Nominal', 'Porsi (%)']],
    body:
      categoryRows.length > 0
        ? categoryRows
        : [['Belum ada data kategori pada filter ini', '-', '-', '-', '-']],
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      textColor: [15, 23, 42],
      cellPadding: 2.2,
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 68 },
      1: { cellWidth: 28 },
      2: { cellWidth: 22, halign: 'right' },
      3: { cellWidth: 40, halign: 'right' },
      4: { cellWidth: 24, halign: 'right' },
    },
  });

  // Section 3: Status Target & Pocket Aktif
  const activePockets = pockets.filter((p) => !p.is_archived);
  if (activePockets.length > 0) {
    cursorY = getLastTableY(doc, cursorY + 20) + 9;
    if (cursorY > pageHeight - 36) {
      doc.addPage();
      cursorY = 18;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('3. Status Target & Pocket Aktif', marginX, cursorY);

    const parentNameMap = new Map<string, string>();
    for (const acc of summary.accountBreakdown) parentNameMap.set(acc.accountId, acc.accountName);
    for (const acc of allAccounts) parentNameMap.set(acc.id, acc.name);

    const pocketBody = activePockets.map((p) => {
      const bal = Number(p.balance) || 0;
      const target = Number(p.target_amount) || 0;
      const { percent } = getPocketProgress(bal, target);
      const parentName = p.parent_account_id ? (parentNameMap.get(p.parent_account_id) ?? '-') : '-';
      return [
        p.name,
        parentName,
        p.pocket_type === 'routine' ? 'Rutin' : 'Akumulasi',
        pdfIDR(bal),
        target > 0 ? pdfIDR(target) : '-',
        target > 0 ? `${percent}%` : '-',
      ];
    });

    autoTable(doc, {
      startY: cursorY + 3,
      margin: { left: marginX, right: marginX, bottom: 18 },
      showHead: 'everyPage',
      head: [['Nama Pocket', 'Rekening Induk', 'Jenis', 'Terkumpul', 'Target', 'Progres (%)']],
      body: pocketBody,
      styles: {
        font: 'helvetica',
        fontSize: 7.5,
        textColor: [15, 23, 42],
        cellPadding: 2.2,
        lineColor: [226, 232, 240],
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { cellWidth: 44 },
        1: { cellWidth: 34 },
        2: { cellWidth: 22 },
        3: { cellWidth: 30, halign: 'right' },
        4: { cellWidth: 30, halign: 'right' },
        5: { cellWidth: 22, halign: 'right' },
      },
    });
  }

  // Footer on Every Page
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 13, pageWidth - marginX, pageHeight - 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Dokumen dihasilkan otomatis oleh KasFlow', marginX, pageHeight - 8);
    doc.text(`Halaman ${page} dari ${totalPages}`, pageWidth - marginX, pageHeight - 8, {
      align: 'right',
    });
  }

  if (typeof document !== 'undefined') {
    doc.save(`KasFlow_EStatement_${getLocalDateKey(new Date())}.pdf`);
  }

  return doc;
}
