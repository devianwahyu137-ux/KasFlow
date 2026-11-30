import {
  formatIDR,
  getLocalDateKey,
  isNonOperationalCategoryName,
  resolveSavingsPurposeDefaults,
  type SavingsPurposeMeta,
} from '../lib/supabase.ts';
import {
  NEW_ACCOUNT_SENTINEL,
  type AiAccountContext,
  type AiCategoryBreakdownContext,
  type AiCategoryBudgetContext,
  type AiCategoryContext,
  type AiCopilotContextPayload,
  type AiCopilotIntent,
  type AiRecentTransactionContext,
  type AiRecurringBillContext,
  type AiSavingsPlacementContext,
  type AiSummaryContext,
} from '../types/aiCopilot.ts';
import type {
  Account,
  AccountType,
  Category,
  CategoryType,
  Transaction,
  TransactionType,
} from '../types/database.ts';
import { computeReportSummary } from './reportAggregator.ts';

export const HIGH_VALUE_THRESHOLD_IDR = 2_500_000;
export const BATCH_CONFIRM_THRESHOLD = 3;

const VALID_INTENTS = new Set<AiCopilotIntent>([
  'create_transactions',
  'create_account',
  'create_category',
  'edit_transaction',
  'reconcile_balance',
  'query_analytics',
  'needs_clarification',
  'unsupported',
]);

export interface ValidatedAiNewAccount {
  name: string;
  accountType: AccountType;
  initialBalance: number;
  isPocket: boolean;
  parentAccountId: string | null;
  parentAccountName: string | null;
  targetAmount: number | null;
  purposeLabel?: string;
  targetDate?: string | null;
  icon?: string;
  color: string;
}

export interface ValidatedAiNewCategory {
  name: string;
  categoryType: CategoryType;
  icon: string;
  color: string;
}

export interface ValidatedAiTransaction {
  type: TransactionType;
  amount: number;
  accountId: string;
  accountName: string;
  toAccountId: string | null;
  toAccountName: string | null;
  categoryId: string | null;
  categoryName: string;
  isOperational: boolean;
  note: string;
  transactionDate: string;
}

export interface ValidatedAiReconcileTarget {
  accountId: string;
  accountName: string;
  currentBalance: number;
  actualBalance: number;
  note: string;
}

export interface ValidatedAiResult {
  intent: AiCopilotIntent;
  reply: string;
  clarificationQuestion?: string;
  clarificationOptions: string[];
  transactions: ValidatedAiTransaction[];
  newAccount?: ValidatedAiNewAccount;
  newCategory?: ValidatedAiNewCategory;
  editTarget?: Transaction;
  reconcileTarget?: ValidatedAiReconcileTarget;
  requiresConfirmation: boolean;
  warningReasons: string[];
  validationError?: string;
}

function normCurrency(amount: number): string {
  return formatIDR(amount).replace(/\u00a0/g, ' ');
}

function resolveAccount(rawIdOrName: unknown, pool: Account[]): Account | null {
  if (typeof rawIdOrName !== 'string') return null;
  const candidate = rawIdOrName.trim();
  if (!candidate) return null;

  const byId = pool.find((a) => a.id === candidate);
  if (byId) return byId;

  const lower = candidate.toLowerCase();
  return pool.find((a) => a.name.trim().toLowerCase() === lower) ?? null;
}

function resolveCategoryForType(
  rawIdOrName: unknown,
  type: Exclude<TransactionType, 'transfer'>,
  categories: Category[],
): { id: string | null; name: string } {
  const pool = categories.filter((c) => c.type === type);
  if (typeof rawIdOrName === 'string' && rawIdOrName.trim()) {
    const candidate = rawIdOrName.trim();
    const byId = pool.find((c) => c.id === candidate);
    if (byId) return { id: byId.id, name: byId.name };

    const lower = candidate.toLowerCase();
    const byName = pool.find((c) => c.name.trim().toLowerCase() === lower);
    if (byName) return { id: byName.id, name: byName.name };
  }

  const fallback =
    type === 'expense'
      ? (pool.find((c) => c.name.trim().toLowerCase() === 'lainnya') ?? pool[0])
      : (pool.find((c) => c.name.trim().toLowerCase() === 'pemasukan utama') ??
        pool.find((c) => c.name.trim().toLowerCase() === 'lainnya') ??
        pool[0]);

  return fallback ? { id: fallback.id, name: fallback.name } : { id: null, name: 'Tanpa Kategori' };
}

function parseIsoDateSafe(rawDate: unknown, fallbackNowIso: string): string {
  if (typeof rawDate === 'string' && rawDate.trim()) {
    const parsed = new Date(rawDate.trim());
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return fallbackNowIso;
}

function notesAreSimilar(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined) =>
    (s ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.includes(na)) return true;
  if (nb.length >= 4 && na.includes(nb)) return true;

  const wordsA = new Set(na.split(' ').filter((w) => w.length >= 3));
  for (const w of nb.split(' ')) {
    if (w.length >= 3 && wordsA.has(w)) return true;
  }
  return false;
}

function hasDuplicateMatch(
  candidate: {
    type: TransactionType;
    amount: number;
    accountId: string;
    accountName: string;
    note: string;
    transactionDate: string;
  },
  recentTransactions: Transaction[],
  accountNameById: Map<string, string>,
  skipTxId?: string,
): boolean {
  const candDateKey = getLocalDateKey(candidate.transactionDate);
  const candMs = new Date(candidate.transactionDate).getTime();
  const candAccLower = candidate.accountName.trim().toLowerCase();

  for (const existing of recentTransactions) {
    if (skipTxId && existing.id === skipTxId) continue;
    if (existing.type !== candidate.type) continue;
    if (Math.round(Number(existing.amount) || 0) !== candidate.amount) continue;

    const existingAccName = accountNameById.get(existing.account_id)?.trim().toLowerCase();
    const sameAccount =
      existing.account_id === candidate.accountId ||
      (candidate.accountId !== NEW_ACCOUNT_SENTINEL &&
        Boolean(existingAccName) &&
        existingAccName === candAccLower);
    if (!sameAccount || !existing.transaction_date) continue;

    if (candDateKey !== 'unknown' && getLocalDateKey(existing.transaction_date) === candDateKey) {
      return true;
    }

    const existingMs = new Date(existing.transaction_date).getTime();
    if (
      Number.isFinite(candMs) &&
      Number.isFinite(existingMs) &&
      Math.abs(candMs - existingMs) <= 86_400_000 &&
      notesAreSimilar(existing.note, candidate.note)
    ) {
      return true;
    }
  }

  return false;
}

function validateNewAccountPayload(
  rawAcc: unknown,
  activeAccounts: Account[],
  mainAccountNames: string[],
): { newAccount?: ValidatedAiNewAccount; warnings: string[]; errorResult?: ValidatedAiResult } {
  if (!rawAcc || typeof rawAcc !== 'object') {
    return {
      warnings: [],
      errorResult: {
        intent: 'unsupported',
        reply: 'Data rekening atau pocket baru dari AI tidak lengkap.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'newAccount kosong.',
      },
    };
  }

  const rec = rawAcc as Record<string, unknown>;
  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  if (!name) {
    return {
      warnings: [],
      errorResult: {
        intent: 'unsupported',
        reply: 'Nama rekening atau pocket wajib diisi.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'newAccount.name kosong.',
      },
    };
  }

  const initialBalance = Math.round(Number(rec.initial_balance ?? 0));
  if (!Number.isFinite(initialBalance) || initialBalance < 0) {
    return {
      warnings: [],
      errorResult: {
        intent: 'unsupported',
        reply: 'Saldo awal rekening tidak valid (minimal Rp 0).',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: `Saldo awal tidak valid: ${String(rec.initial_balance)}`,
      },
    };
  }

  const isPocket = Boolean(rec.is_pocket);
  const mainAccountsPool = activeAccounts.filter((a) => a.parent_account_id === null);
  let parentAccount: Account | null = null;
  let targetAmount: number | null = null;

  if (isPocket) {
    const rawParent =
      typeof rec.parent_account_id === 'string' ? rec.parent_account_id.trim() : '';
    if (!rawParent) {
      if (mainAccountsPool.length > 0) {
        return {
          warnings: [],
          errorResult: {
            intent: 'needs_clarification',
            reply: `Di rekening utama mana pocket "${name}" akan dibuat?`,
            clarificationQuestion: `Pilih rekening induk untuk pocket "${name}":`,
            clarificationOptions: mainAccountNames,
            transactions: [],
            requiresConfirmation: false,
            warningReasons: [],
          },
        };
      }
      return {
        warnings: [],
        errorResult: {
          intent: 'unsupported',
          reply: 'Buat rekening utama terlebih dahulu sebelum membuat pocket.',
          clarificationOptions: [],
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
          validationError: 'Tidak ada rekening utama untuk pocket.',
        },
      };
    }

    parentAccount = resolveAccount(rawParent, mainAccountsPool);
    if (!parentAccount) {
      return {
        warnings: [],
        errorResult: {
          intent: 'unsupported',
          reply: `Rekening induk "${rawParent}" tidak ditemukan pada daftar rekening utama Anda.`,
          clarificationOptions: [],
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
          validationError: `parent_account_id tidak valid: ${rawParent}`,
        },
      };
    }

    if (rec.target_amount !== null && rec.target_amount !== undefined) {
      const parsedTarget = Math.round(Number(rec.target_amount));
      if (!Number.isFinite(parsedTarget) || parsedTarget < 0) {
        return {
          warnings: [],
          errorResult: {
            intent: 'unsupported',
            reply: 'Nominal target pocket tidak valid.',
            clarificationOptions: [],
            transactions: [],
            requiresConfirmation: false,
            warningReasons: [],
            validationError: `target_amount tidak valid: ${String(rec.target_amount)}`,
          },
        };
      }
      targetAmount = parsedTarget;
    }
  }

  const rawType = rec.account_type;
  const accountType: AccountType =
    isPocket && parentAccount
      ? parentAccount.type
      : rawType === 'bank' || rawType === 'ewallet' || rawType === 'cash'
        ? rawType
        : 'bank';

  const rawColor = typeof rec.color === 'string' ? rec.color.trim() : '';
  const hasExplicitHex = /^#[0-9A-Fa-f]{6}$/.test(rawColor);
  const rawPurpose = typeof rec.purpose_label === 'string' ? rec.purpose_label.trim() : '';
  const rawTargetDate = typeof rec.target_date === 'string' ? rec.target_date.trim() : '';
  const targetDate = /^\d{4}-\d{2}-\d{2}/.test(rawTargetDate) ? rawTargetDate.slice(0, 10) : null;
  const resolvedPurpose = isPocket
    ? resolveSavingsPurposeDefaults(rawPurpose || name)
    : rawPurpose
      ? resolveSavingsPurposeDefaults(rawPurpose)
      : null;

  const color = hasExplicitHex ? rawColor : (resolvedPurpose?.color ?? '#10B981');

  const warnings: string[] = [
    `Konfirmasi diperlukan sebelum membuat ${isPocket ? 'tabungan' : 'rekening'} baru "${name}".`,
  ];
  if (isPocket && parentAccount && initialBalance > (Number(parentAccount.balance) || 0)) {
    warnings.push(
      `Peringatan Saldo: Saldo Bebas Pakai ${parentAccount.name} (${normCurrency(Number(parentAccount.balance) || 0)}) tidak mencukupi untuk setor awal ${normCurrency(initialBalance)}.`,
    );
  }
  if (activeAccounts.some((a) => a.name.trim().toLowerCase() === name.toLowerCase())) {
    warnings.push(`Sudah ada akun bernama "${name}" di daftar KasFlow Anda.`);
  }

  const baseAccount: ValidatedAiNewAccount = {
    name,
    accountType,
    initialBalance,
    isPocket,
    parentAccountId: parentAccount ? parentAccount.id : null,
    parentAccountName: parentAccount ? parentAccount.name : null,
    targetAmount,
    color,
  };

  if (isPocket || rawPurpose || targetDate) {
    baseAccount.purposeLabel =
      rawPurpose || resolvedPurpose?.purposeLabel || 'Tabungan Kustom';
    baseAccount.icon = resolvedPurpose?.icon ?? 'piggy-bank';
    if (targetDate) {
      baseAccount.targetDate = targetDate;
    }
  }

  return {
    warnings,
    newAccount: baseAccount,
  };
}

export function validateAiCopilotResponse(
  rawPayload: unknown,
  accounts: Account[],
  categories: Category[],
  recentTransactions: Transaction[],
  nowIso = new Date().toISOString(),
): ValidatedAiResult {
  const activeAccounts = accounts.filter((a) => !a.is_archived);
  const mainAccountNames = activeAccounts
    .filter((a) => a.parent_account_id === null)
    .map((a) => a.name);
  const accountNameById = new Map<string, string>();
  for (const acc of accounts) accountNameById.set(acc.id, acc.name);

  if (!rawPayload || typeof rawPayload !== 'object') {
    return {
      intent: 'unsupported',
      reply: 'Respons AI tidak dapat dibaca. Silakan ulangi perintah Anda.',
      clarificationOptions: [],
      transactions: [],
      requiresConfirmation: false,
      warningReasons: [],
      validationError: 'Payload AI bukan objek JSON valid.',
    };
  }

  const payload = rawPayload as Record<string, unknown>;
  const rawIntent = payload.intent;
  const intent: AiCopilotIntent =
    typeof rawIntent === 'string' && VALID_INTENTS.has(rawIntent as AiCopilotIntent)
      ? (rawIntent as AiCopilotIntent)
      : 'unsupported';

  const reply =
    typeof payload.reply === 'string' && payload.reply.trim()
      ? payload.reply.trim()
      : 'Permintaan diproses oleh Asisten AI.';

  const clarificationQuestion =
    typeof payload.clarificationQuestion === 'string' && payload.clarificationQuestion.trim()
      ? payload.clarificationQuestion.trim()
      : undefined;

  const clarificationOptions = Array.isArray(payload.clarificationOptions)
    ? payload.clarificationOptions
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((s) => s.trim())
    : [];

  if (intent === 'needs_clarification') {
    return {
      intent: 'needs_clarification',
      reply: clarificationQuestion ?? reply,
      clarificationQuestion: clarificationQuestion ?? reply,
      clarificationOptions:
        clarificationOptions.length > 0 ? clarificationOptions : mainAccountNames,
      transactions: [],
      requiresConfirmation: false,
      warningReasons: [],
    };
  }

  if (intent === 'query_analytics' || intent === 'unsupported') {
    return {
      intent,
      reply,
      clarificationOptions: [],
      transactions: [],
      requiresConfirmation: false,
      warningReasons: [],
    };
  }

  // Create Category Validation
  if (intent === 'create_category') {
    const rawCat = payload.newCategory as Record<string, unknown> | undefined;
    const name = rawCat && typeof rawCat.name === 'string' ? rawCat.name.trim() : '';
    if (!rawCat || !name) {
      return {
        intent: 'unsupported',
        reply: 'Nama kategori baru dari AI tidak lengkap.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'newCategory.name kosong.',
      };
    }

    const catType: CategoryType = rawCat.category_type === 'income' ? 'income' : 'expense';
    if (
      categories.some(
        (c) => c.type === catType && c.name.trim().toLowerCase() === name.toLowerCase(),
      )
    ) {
      return {
        intent: 'unsupported',
        reply: `Kategori "${name}" (${catType === 'income' ? 'Pemasukan' : 'Pengeluaran'}) sudah tersedia di daftar Anda.`,
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
      };
    }

    const icon =
      typeof rawCat.icon === 'string' && rawCat.icon.trim() ? rawCat.icon.trim() : 'tag';
    const rawColor = typeof rawCat.color === 'string' ? rawCat.color.trim() : '';
    const color = /^#[0-9A-Fa-f]{6}$/.test(rawColor) ? rawColor : '#10B981';

    return {
      intent: 'create_category',
      reply,
      clarificationOptions: [],
      transactions: [],
      newCategory: {
        name,
        categoryType: catType,
        icon,
        color,
      },
      requiresConfirmation: true,
      warningReasons: [
        `Konfirmasi diperlukan sebelum menambahkan kategori ${catType === 'income' ? 'pemasukan' : 'pengeluaran'} "${name}".`,
      ],
    };
  }

  // Reconcile Balance Validation
  if (intent === 'reconcile_balance') {
    const rawTarget = payload.reconcileTarget as Record<string, unknown> | undefined;
    if (!rawTarget || typeof rawTarget !== 'object') {
      return {
        intent: 'unsupported',
        reply: 'Data target penyesuaian saldo tidak lengkap.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'reconcileTarget kosong.',
      };
    }

    const rawAccId = typeof rawTarget.account_id === 'string' ? rawTarget.account_id.trim() : '';
    if (!rawAccId) {
      return {
        intent: 'needs_clarification',
        reply: 'Rekening mana yang saldonya ingin disesuaikan?',
        clarificationQuestion: 'Rekening mana yang saldonya ingin disesuaikan?',
        clarificationOptions: mainAccountNames,
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
      };
    }

    const acc = resolveAccount(rawAccId, activeAccounts);
    if (!acc) {
      return {
        intent: 'unsupported',
        reply: `Rekening "${rawAccId}" tidak ditemukan di daftar akun KasFlow Anda.`,
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: `Rekening tidak valid: ${rawAccId}`,
      };
    }

    const actual = Math.round(Number(rawTarget.actual_balance));
    if (!Number.isFinite(actual) || actual < 0) {
      return {
        intent: 'unsupported',
        reply: 'Nominal saldo aktual harus berupa angka valid minimal Rp 0.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'Saldo aktual tidak valid.',
      };
    }

    const note =
      typeof rawTarget.note === 'string' && rawTarget.note.trim()
        ? rawTarget.note.trim()
        : 'Penyesuaian Saldo';

    return {
      intent: 'reconcile_balance',
      reply,
      clarificationOptions: [],
      transactions: [],
      reconcileTarget: {
        accountId: acc.id,
        accountName: acc.name,
        currentBalance: Number(acc.balance) || 0,
        actualBalance: actual,
        note,
      },
      requiresConfirmation: true,
      warningReasons: [
        `Penyesuaian saldo ${acc.name} dari ${normCurrency(Number(acc.balance) || 0)} menjadi ${normCurrency(actual)} memerlukan konfirmasi.`,
      ],
    };
  }

  const rawTxs = Array.isArray(payload.transactions) ? payload.transactions : [];
  const hasNewAccountPayload = Boolean(payload.newAccount && typeof payload.newAccount === 'object');

  // Validate optional/required newAccount when intent is create_account or mixed create_transactions + newAccount
  let validatedNewAccount: ValidatedAiNewAccount | undefined;
  const warningReasons: string[] = [];
  let requiresConfirmation = false;

  if (intent === 'create_account' || (intent === 'create_transactions' && hasNewAccountPayload)) {
    const accValidation = validateNewAccountPayload(
      payload.newAccount,
      activeAccounts,
      mainAccountNames,
    );
    if (accValidation.errorResult) {
      return accValidation.errorResult;
    }
    validatedNewAccount = accValidation.newAccount;
    requiresConfirmation = true;
    warningReasons.push(...accValidation.warnings);

    // Pure create_account without transactions returns cleanly here
    if (rawTxs.length === 0) {
      return {
        intent: 'create_account',
        reply,
        clarificationOptions: [],
        transactions: [],
        newAccount: validatedNewAccount,
        requiresConfirmation: true,
        warningReasons: Array.from(new Set(warningReasons)),
      };
    }
  }

  // Transaction Create / Edit (including mixed create_transactions + newAccount)
  let editTarget: Transaction | undefined;
  if (intent === 'edit_transaction') {
    const editId = typeof payload.editTargetId === 'string' ? payload.editTargetId.trim() : '';
    editTarget = recentTransactions.find((t) => t.id === editId);
    if (!editTarget) {
      return {
        intent: 'unsupported',
        reply:
          'Transaksi yang ingin diubah tidak ditemukan pada riwayat terbaru Anda. Coba edit langsung dari daftar transaksi.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: `editTargetId tidak ditemukan: ${editId || '(kosong)'}`,
      };
    }
    requiresConfirmation = true;
    warningReasons.push('Perubahan transaksi yang sudah tercatat memerlukan konfirmasi.');
  }

  if (rawTxs.length === 0) {
    return {
      intent: 'unsupported',
      reply: 'Tidak ada rincian transaksi yang terdeteksi dari perintah Anda.',
      clarificationOptions: [],
      transactions: [],
      requiresConfirmation: false,
      warningReasons: [],
      validationError: 'Array transactions kosong.',
    };
  }

  const matchesNewAccountRef = (rawRef: string): boolean => {
    if (!validatedNewAccount) return false;
    if (rawRef === NEW_ACCOUNT_SENTINEL) return true;
    return rawRef.toLowerCase() === validatedNewAccount.name.toLowerCase();
  };

  // Track simulated balances across batch (including any pending newAccount) to detect overdrafts.
  const simBalances = new Map<string, number>();
  for (const acc of activeAccounts) {
    simBalances.set(acc.id, Number(acc.balance) || 0);
  }
  if (validatedNewAccount) {
    simBalances.set(NEW_ACCOUNT_SENTINEL, validatedNewAccount.initialBalance);
    if (validatedNewAccount.isPocket && validatedNewAccount.initialBalance > 0 && validatedNewAccount.parentAccountId) {
      const parentBal = simBalances.get(validatedNewAccount.parentAccountId);
      if (parentBal !== undefined) {
        simBalances.set(
          validatedNewAccount.parentAccountId,
          parentBal - validatedNewAccount.initialBalance,
        );
      }
    }
  }
  if (editTarget) {
    const prevFrom = simBalances.get(editTarget.account_id);
    if (prevFrom !== undefined) {
      if (editTarget.type === 'income') simBalances.set(editTarget.account_id, prevFrom - editTarget.amount);
      else if (editTarget.type === 'expense') simBalances.set(editTarget.account_id, prevFrom + editTarget.amount);
      else if (editTarget.type === 'transfer') {
        simBalances.set(editTarget.account_id, prevFrom + editTarget.amount);
        if (editTarget.to_account_id) {
          const prevTo = simBalances.get(editTarget.to_account_id);
          if (prevTo !== undefined) {
            simBalances.set(editTarget.to_account_id, prevTo - editTarget.amount);
          }
        }
      }
    }
  }

  const validated: ValidatedAiTransaction[] = [];

  for (const item of rawTxs) {
    if (!item || typeof item !== 'object') {
      return {
        intent: 'unsupported',
        reply: 'Format item transaksi dari AI tidak valid.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: 'Item transaksi bukan objek.',
      };
    }

    const row = item as Record<string, unknown>;
    const type = row.type;
    if (type !== 'income' && type !== 'expense' && type !== 'transfer') {
      return {
        intent: 'unsupported',
        reply: 'Jenis transaksi dari AI tidak dikenali.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: `Tipe transaksi tidak valid: ${String(type)}`,
      };
    }

    const amount = Math.round(Number(row.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        intent: 'unsupported',
        reply: 'Nominal transaksi harus lebih dari Rp 0.',
        clarificationOptions: [],
        transactions: [],
        requiresConfirmation: false,
        warningReasons: [],
        validationError: `Nominal tidak valid: ${String(row.amount)}`,
      };
    }

    const rawAccountId = typeof row.account_id === 'string' ? row.account_id.trim() : '';
    let fromId = '';
    let fromName = '';

    if (matchesNewAccountRef(rawAccountId) && validatedNewAccount) {
      fromId = NEW_ACCOUNT_SENTINEL;
      fromName = validatedNewAccount.name;
    } else if (!rawAccountId) {
      if (validatedNewAccount) {
        fromId = NEW_ACCOUNT_SENTINEL;
        fromName = validatedNewAccount.name;
      } else if (mainAccountNames.length > 0) {
        return {
          intent: 'needs_clarification',
          reply: 'Rekening atau dompet mana yang digunakan untuk transaksi ini?',
          clarificationQuestion: 'Rekening atau dompet mana yang digunakan untuk transaksi ini?',
          clarificationOptions: mainAccountNames,
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
        };
      } else {
        return {
          intent: 'unsupported',
          reply: 'Tambahkan rekening utama terlebih dahulu di halaman Rekening.',
          clarificationOptions: [],
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
          validationError: 'Tidak ada rekening aktif.',
        };
      }
    } else {
      const fromAccount = resolveAccount(rawAccountId, activeAccounts);
      if (!fromAccount) {
        return {
          intent: 'unsupported',
          reply: `Rekening "${rawAccountId}" tidak ditemukan di daftar akun KasFlow Anda.`,
          clarificationOptions: [],
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
          validationError: `account_id tidak valid: ${rawAccountId}`,
        };
      }
      fromId = fromAccount.id;
      fromName = fromAccount.name;
    }

    let toId: string | null = null;
    let toName: string | null = null;
    if (type === 'transfer') {
      const rawToId = typeof row.to_account_id === 'string' ? row.to_account_id.trim() : '';
      if (matchesNewAccountRef(rawToId) && validatedNewAccount) {
        toId = NEW_ACCOUNT_SENTINEL;
        toName = validatedNewAccount.name;
      } else if (!rawToId) {
        const destOptions = [
          ...activeAccounts.filter((a) => a.id !== fromId).map((a) => a.name),
          ...(validatedNewAccount && fromId !== NEW_ACCOUNT_SENTINEL
            ? [validatedNewAccount.name]
            : []),
        ];
        return {
          intent: 'needs_clarification',
          reply: `Ke rekening atau pocket mana dana dari ${fromName} ingin ditransfer?`,
          clarificationQuestion: `Ke rekening atau pocket mana dana dari ${fromName} ingin ditransfer?`,
          clarificationOptions: destOptions,
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
        };
      } else {
        const toAccount = resolveAccount(rawToId, activeAccounts);
        if (!toAccount) {
          return {
            intent: 'unsupported',
            reply: `Rekening tujuan "${rawToId}" tidak ditemukan di daftar akun KasFlow Anda.`,
            clarificationOptions: [],
            transactions: [],
            requiresConfirmation: false,
            warningReasons: [],
            validationError: `to_account_id tidak valid: ${rawToId}`,
          };
        }
        toId = toAccount.id;
        toName = toAccount.name;
      }

      if (toId === fromId) {
        return {
          intent: 'needs_clarification',
          reply: `Rekening asal dan tujuan tidak boleh sama (${fromName}). Pilih tujuan transfer lainnya.`,
          clarificationQuestion: `Pilih rekening/pocket tujuan selain ${fromName}:`,
          clarificationOptions: activeAccounts
            .filter((a) => a.id !== fromId)
            .map((a) => a.name),
          transactions: [],
          requiresConfirmation: false,
          warningReasons: [],
        };
      }
    }

    const categoryResolved =
      type === 'transfer'
        ? { id: null, name: 'Transfer' }
        : resolveCategoryForType(row.category_id, type, categories);

    const isOperational =
      type === 'expense' && isNonOperationalCategoryName(categoryResolved.name)
        ? false
        : typeof row.is_operational === 'boolean'
          ? row.is_operational
          : type !== 'transfer';

    const note =
      typeof row.note === 'string' && row.note.trim()
        ? row.note.trim()
        : categoryResolved.name;

    const transactionDate = parseIsoDateSafe(row.transaction_date, nowIso);

    if (amount >= HIGH_VALUE_THRESHOLD_IDR) {
      requiresConfirmation = true;
      warningReasons.push(
        `Nominal besar (${normCurrency(amount)} >= ${normCurrency(HIGH_VALUE_THRESHOLD_IDR)}).`,
      );
    }

    if (
      hasDuplicateMatch(
        {
          type,
          amount,
          accountId: fromId,
          accountName: fromName,
          note,
          transactionDate,
        },
        recentTransactions,
        accountNameById,
        editTarget?.id,
      )
    ) {
      requiresConfirmation = true;
      warningReasons.push(
        `Potensi duplikat terdeteksi: ${note} (${normCurrency(amount)} di ${fromName}) mirip transaksi yang sudah tercatat.`,
      );
    }

    const currentFromBal = simBalances.get(fromId) ?? 0;
    if (type === 'expense' || type === 'transfer') {
      if (currentFromBal < amount) {
        requiresConfirmation = true;
        warningReasons.push(
          `Peringatan Saldo: Saldo ${fromName} (${normCurrency(currentFromBal)}) tidak mencukupi untuk nominal ${normCurrency(amount)}.`,
        );
      }
      simBalances.set(fromId, currentFromBal - amount);
      if (type === 'transfer' && toId) {
        simBalances.set(toId, (simBalances.get(toId) ?? 0) + amount);
      }
    } else {
      simBalances.set(fromId, currentFromBal + amount);
    }

    validated.push({
      type,
      amount,
      accountId: fromId,
      accountName: fromName,
      toAccountId: toId,
      toAccountName: toName,
      categoryId: categoryResolved.id,
      categoryName: categoryResolved.name,
      isOperational,
      note,
      transactionDate,
    });
  }

  if (intent === 'edit_transaction') {
    return {
      intent: 'edit_transaction',
      reply,
      clarificationOptions: [],
      transactions: [validated[0]],
      editTarget,
      requiresConfirmation: true,
      warningReasons: Array.from(new Set(warningReasons)),
    };
  }

  if (validated.length >= BATCH_CONFIRM_THRESHOLD) {
    requiresConfirmation = true;
    warningReasons.push(`Batch berisi ${validated.length} transaksi sekaligus.`);
  }

  return {
    intent: 'create_transactions',
    reply,
    clarificationOptions: [],
    transactions: validated,
    newAccount: validatedNewAccount,
    requiresConfirmation,
    warningReasons: Array.from(new Set(warningReasons)),
  };
}

export function buildAiCopilotContext(params: {
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  accountMap: Record<string, Account>;
  categoryMap: Record<string, Category>;
  summary: AiSummaryContext;
  savingsMeta?: Record<string, SavingsPurposeMeta>;
  categoryBudgets?: Record<string, number>;
  recurringBills?: Array<{ name: string; amount: number; dueDay: number; accountId: string }>;
  now?: Date;
}): AiCopilotContextPayload {
  const {
    accounts,
    categories,
    transactions,
    accountMap,
    categoryMap,
    summary,
    savingsMeta = {},
    categoryBudgets = {},
    recurringBills = [],
    now = new Date(),
  } = params;

  const active = accounts.filter((a) => !a.is_archived);
  const allocatedByParent = new Map<string, number>();
  for (const acc of active) {
    if (acc.parent_account_id) {
      allocatedByParent.set(
        acc.parent_account_id,
        (allocatedByParent.get(acc.parent_account_id) ?? 0) + (Number(acc.balance) || 0),
      );
    }
  }

  const aiAccounts: AiAccountContext[] = active.map((acc) => {
    const isPocket = acc.parent_account_id !== null;
    const rawBal = Number(acc.balance) || 0;
    const allocated = !isPocket ? (allocatedByParent.get(acc.id) ?? 0) : 0;
    const parentName =
      isPocket && acc.parent_account_id ? (accountMap[acc.parent_account_id]?.name ?? null) : null;
    return {
      id: acc.id,
      name: acc.name,
      type: acc.type,
      balance: isPocket ? rawBal : rawBal + allocated,
      free_balance: rawBal,
      is_pocket: isPocket,
      parent_name: parentName,
      target_amount: acc.target_amount !== null ? Number(acc.target_amount) : null,
    };
  });

  const aiCategories: AiCategoryContext[] = categories.map((c) => ({
    id: c.id,
    name: c.name,
    type: c.type,
  }));

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
  const monthTxs = transactions.filter((tx) => {
    const ms = new Date(tx.transaction_date).getTime();
    return ms >= monthStart && ms <= monthEnd;
  });
  const monthReport = computeReportSummary(monthTxs, active, categories);

  const breakdownByKey = new Map<string, AiCategoryBreakdownContext>();
  for (const item of monthReport.expenseByCategory) {
    breakdownByKey.set(item.categoryId, {
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      expenseAmount: item.amount,
      incomeAmount: 0,
      count: item.count,
      expenseSharePct: item.percentage,
    });
  }
  for (const item of monthReport.incomeByCategory) {
    const existing = breakdownByKey.get(item.categoryId);
    if (existing) {
      existing.incomeAmount += item.amount;
      existing.count += item.count;
    } else {
      breakdownByKey.set(item.categoryId, {
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        expenseAmount: 0,
        incomeAmount: item.amount,
        count: item.count,
        expenseSharePct: 0,
      });
    }
  }
  const categoryBreakdown = Array.from(breakdownByKey.values());

  const spentMap = new Map(monthReport.expenseByCategory.map((e) => [e.categoryId, e.amount]));
  const aiCategoryBudgets: AiCategoryBudgetContext[] = Object.entries(categoryBudgets)
    .filter(([, limit]) => limit > 0)
    .map(([categoryId, limit]) => {
      const spent = spentMap.get(categoryId) ?? 0;
      return {
        categoryId,
        categoryName: categoryMap[categoryId]?.name ?? 'Kategori',
        limit,
        spent,
        remaining: Math.max(0, limit - spent),
        pct: Math.round((spent / limit) * 100),
      };
    });

  const savingsPlacements: AiSavingsPlacementContext[] = active
    .filter((acc) => acc.parent_account_id !== null)
    .map((acc) => {
      const target = acc.target_amount !== null && Number(acc.target_amount) > 0 ? Number(acc.target_amount) : null;
      const meta = savingsMeta[acc.id];
      const purposeLabel =
        meta?.purposeLabel?.trim() ||
        (acc.pocket_type === 'routine'
          ? 'Alokasi Rutin'
          : resolveSavingsPurposeDefaults(acc.name).purposeLabel);
      return {
        id: acc.id,
        name: acc.name,
        purposeLabel,
        parent_name: acc.parent_account_id ? (accountMap[acc.parent_account_id]?.name ?? null) : null,
        balance: Number(acc.balance) || 0,
        target_amount: target,
        targetDate: meta?.targetDate ?? null,
        mode: target !== null ? 'berbasis_target' : acc.pocket_type === 'routine' ? 'rutin' : 'bebas_target',
      };
    });
  const totalSavings = savingsPlacements.reduce((sum, p) => sum + p.balance, 0);

  const aiRecurringBills: AiRecurringBillContext[] = recurringBills.map((b) => ({
    name: b.name,
    amount: b.amount,
    dueDay: b.dueDay,
    accountName: b.accountId ? (accountMap[b.accountId]?.name ?? null) : null,
  }));

  const aiRecent: AiRecentTransactionContext[] = transactions.slice(0, 25).map((tx) => ({
    id: tx.id,
    type: tx.type,
    amount: Number(tx.amount) || 0,
    account_name: accountMap[tx.account_id]?.name ?? 'Rekening',
    to_account_name: tx.to_account_id ? (accountMap[tx.to_account_id]?.name ?? null) : null,
    category_name: tx.category_id ? (categoryMap[tx.category_id]?.name ?? null) : null,
    is_operational: tx.is_operational,
    note: tx.note,
    transaction_date: tx.transaction_date,
  }));

  // Format todayIso explicitly with local offset so AI preserves local WIB day boundaries accurately.
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMin = -now.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absOff = Math.abs(offsetMin);
  const offsetStr = `${sign}${pad(Math.floor(absOff / 60))}:${pad(absOff % 60)}`;
  const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}${offsetStr}`;

  return {
    accounts: aiAccounts,
    categories: aiCategories,
    summary,
    categoryBreakdown,
    categoryBudgets: aiCategoryBudgets,
    savingsPlacements,
    totalSavings,
    recurringBills: aiRecurringBills,
    recentTransactions: aiRecent,
    todayIso,
    timezone: 'Asia/Jakarta',
  };
}
