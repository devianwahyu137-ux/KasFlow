import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  RotateCcw,
  Scale,
  Send,
  Sparkles,
  Undo2,
  X,
  ZoomIn,
} from 'lucide-react';
import { CategoryIcon } from './CategoryIcon';
import { QuickTransactionModal, type QuickTransactionPrefill } from './QuickTransactionModal';
import { useAccounts } from '../hooks/useAccounts';
import { useAuth } from '../hooks/useAuth';
import { useCategories } from '../hooks/useCategories';
import { usePreferences } from '../hooks/usePreferences';
import { useTransactions } from '../hooks/useTransactions';
import {
  ACCOUNT_TYPE_LABELS,
  emitDataChanged,
  formatIDR,
  supabase,
} from '../lib/supabase';
import { NEW_ACCOUNT_SENTINEL, type AiModelResponse } from '../types/aiCopilot';
import type { AccountInsert, AccountType, Category, Transaction } from '../types/database';
import {
  buildAiCopilotContext,
  validateAiCopilotResponse,
  type ValidatedAiResult,
  type ValidatedAiTransaction,
} from '../utils/aiCopilotValidator';
import { computeReportSummary } from '../utils/reportAggregator';

const CHAT_STORAGE_KEY = 'kasflow_ai_chat_v1';
const EXEC_MODE_STORAGE_KEY = 'kasflow_ai_exec_mode';
const MAX_STORED_MESSAGES = 30;
const MAX_IMAGES = 3;
const IMAGE_MAX_DIMENSION = 1600;
const IMAGE_JPEG_QUALITY = 0.85;

const ACCOUNT_ICON_BY_TYPE: Record<AccountType, string> = {
  bank: 'landmark',
  ewallet: 'smartphone',
  cash: 'banknote',
};

const dateBadgeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const timeBadgeFormatter = new Intl.DateTimeFormat('id-ID', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatTxDateTimeBadge(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const dateStr = dateBadgeFormatter.format(d);
  const timeStr = timeBadgeFormatter.format(d).replace(/\./g, ':');
  return `${dateStr} · ${timeStr}`;
}

type ExecutionMode = 'auto' | 'confirm';
type CardStatus = 'draft' | 'executed' | 'undone' | 'cancelled' | 'error';

interface PendingImage {
  id: string;
  base64: string;
  mimeType: string;
  previewUrl: string;
}

interface CreatedAccountReceipt {
  id: string;
  name: string;
  isPocket: boolean;
  projectedBalance: number;
}

interface ActionState {
  result: ValidatedAiResult;
  status: CardStatus;
  busy?: boolean;
  errorText?: string;
  createdIds?: string[];
  createdAccountInfo?: CreatedAccountReceipt;
  previousTxSnapshot?: Transaction;
  reconcileUndo?: {
    accountId: string;
    previousBalance: number;
    insertedTxId: string | null;
  };
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  imageCount?: number;
  imagePreviewUrls?: string[];
  action?: ActionState;
  isError?: boolean;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function makeMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadStoredMessages(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChatMessage[]) : [];
  } catch {
    return [];
  }
}

function saveStoredMessages(messages: ChatMessage[]): void {
  try {
    const trimmed = messages.slice(-MAX_STORED_MESSAGES).map((m) => ({
      ...m,
      // Omit large image data URLs from sessionStorage to stay cleanly within quota.
      imagePreviewUrls: undefined,
      action: m.action ? { ...m.action, busy: false } : undefined,
    }));
    sessionStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

function loadExecMode(): ExecutionMode {
  try {
    return localStorage.getItem(EXEC_MODE_STORAGE_KEY) === 'confirm' ? 'confirm' : 'auto';
  } catch {
    return 'auto';
  }
}

async function compressImageToJpeg(file: Blob): Promise<PendingImage> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca file gambar.'));
      el.src = objectUrl;
    });

    const scale = Math.min(
      1,
      IMAGE_MAX_DIMENSION / Math.max(img.width || 1, img.height || 1),
    );
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Kanvas browser tidak tersedia.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const dataUrl = canvas.toDataURL('image/jpeg', IMAGE_JPEG_QUALITY);
    const base64 = dataUrl.split(',')[1] ?? '';
    return {
      id: makeMessageId(),
      base64,
      mimeType: 'image/jpeg',
      previewUrl: dataUrl,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function buildBatchSummaryText(transactions: ValidatedAiTransaction[]): string {
  let inc = 0;
  let exp = 0;
  let trf = 0;
  for (const tx of transactions) {
    if (tx.type === 'income') inc += tx.amount;
    else if (tx.type === 'expense') exp += tx.amount;
    else trf += tx.amount;
  }
  const parts: string[] = [];
  if (exp > 0) parts.push(`Total Keluar ${formatIDR(exp)}`);
  if (inc > 0) parts.push(`Total Masuk ${formatIDR(inc)}`);
  if (trf > 0) parts.push(`Transfer ${formatIDR(trf)}`);
  return `${transactions.length} Transaksi${parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}`;
}

export function AiCopilotDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const {
    accounts,
    mainAccounts,
    accountMap,
    totalFreeBalance,
    totalAllocatedBalance,
    totalPhysicalBalance,
  } = useAccounts();
  const { categories } = useCategories();
  const {
    transactions,
    monthlyIncome,
    monthlyExpense,
    monthlyOperationalExpense,
  } = useTransactions();
  const {
    monthlyBudget,
    categoryBudgets,
    recurringBills,
    savingsMeta,
    saveSavingsMeta,
  } = usePreferences();

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadStoredMessages());
  const [execMode, setExecMode] = useState<ExecutionMode>(() => loadExecMode());
  const [input, setInput] = useState('');
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [editingTxModal, setEditingTxModal] = useState<Transaction | null>(null);
  const [prefillTxModal, setPrefillTxModal] = useState<QuickTransactionPrefill | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  const categoryMap = useMemo(() => {
    const map: Record<string, Category> = {};
    for (const c of categories) map[c.id] = c;
    return map;
  }, [categories]);

  const starterPrompts = useMemo(() => {
    if (mainAccounts.length === 0) {
      return [
        'Buatkan rekening SeaBank saldo 100rb',
        'Buatkan rekening Bank Jago',
        'Buatkan dompet Cash',
      ];
    }
    const preferredAcc =
      mainAccounts.find((a) => /jago/i.test(a.name))?.name ?? mainAccounts[0].name;
    return [
      `Bensin 25rb pake ${preferredAcc}`,
      `Buatkan tabungan nikah di ${preferredAcc}`,
      'Cek tabunganku & pos pengeluaran',
      'Cek pengeluaran operasional bulan ini',
    ];
  }, [mainAccounts]);

  useEffect(() => {
    saveStoredMessages(messages);
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem(EXEC_MODE_STORAGE_KEY, execMode);
    } catch {
      // Ignore storage failures.
    }
  }, [execMode]);

  useEffect(() => {
    if (!open) return;
    let rafId = 0;
    const timer = window.setTimeout(() => {
      rafId = window.requestAnimationFrame(() => {
        chatScrollRef.current?.scrollTo({
          top: chatScrollRef.current.scrollHeight,
          behavior: 'smooth',
        });
      });
    }, 40);
    return () => {
      window.clearTimeout(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [open, messages, sending]);

  useEffect(() => {
    if (!open || editingTxModal || prefillTxModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (lightboxUrl) {
        setLightboxUrl(null);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, editingTxModal, prefillTxModal, lightboxUrl]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  if (!open) return null;

  function buildContextSnapshot() {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();
    const monthTxs = transactions.filter((tx) => {
      const ms = new Date(tx.transaction_date).getTime();
      return ms >= monthStart && ms <= monthEnd;
    });
    const monthSummary = computeReportSummary(monthTxs, accounts, categories);

    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const currentDay = Math.max(1, now.getDate());
    const remainingDays = Math.max(1, daysInMonth - currentDay + 1);
    const remainingBudget = Math.max(0, monthlyBudget - monthlyOperationalExpense);

    return buildAiCopilotContext({
      accounts,
      categories,
      transactions,
      accountMap,
      categoryMap,
      savingsMeta,
      categoryBudgets,
      recurringBills,
      now,
      summary: {
        totalBalance: totalPhysicalBalance,
        freeCash: totalFreeBalance,
        lockedPocket: totalAllocatedBalance,
        monthlyIncome,
        monthlyExpense,
        operationalExpense: monthSummary.cashflow.operationalExpense,
        nonOperationalExpense: monthSummary.cashflow.nonOperationalExpense,
        dailyAverage: Math.round(monthlyOperationalExpense / currentDay),
        safeDailySpend: monthlyBudget > 0 ? Math.round(remainingBudget / remainingDays) : 0,
        savingsRate: monthSummary.cashflow.savingsRate,
      },
    });
  }

  async function executeValidatedAction(
    validated: ValidatedAiResult,
  ): Promise<
    Pick<
      ActionState,
      | 'status'
      | 'errorText'
      | 'createdIds'
      | 'createdAccountInfo'
      | 'previousTxSnapshot'
      | 'reconcileUndo'
    >
  > {
    if (validated.intent === 'create_category' && validated.newCategory) {
      if (!user) {
        return { status: 'error', errorText: 'Sesi pengguna tidak ditemukan.' };
      }
      const { error: catErr } = await supabase.from('categories').insert({
        user_id: user.id,
        name: validated.newCategory.name,
        type: validated.newCategory.categoryType,
        icon: validated.newCategory.icon || 'tag',
      });
      if (catErr) {
        return { status: 'error', errorText: catErr.message };
      }
      emitDataChanged();
      return { status: 'executed' };
    }

    // 1. Create new account/Tabunganku first when included (supports pure create_account and mixed create_transactions + newAccount)
    let createdAccountInfo: CreatedAccountReceipt | undefined;
    let resolvedNewAccountId: string | null = null;
    const preCreatedTxIds: string[] = [];

    if (validated.newAccount) {
      if (!user) {
        return { status: 'error', errorText: 'Sesi pengguna tidak ditemukan.' };
      }
      const target = validated.newAccount;
      const insertPayload: AccountInsert = target.isPocket
        ? {
            user_id: user.id,
            name: target.name,
            type: target.accountType,
            parent_account_id: target.parentAccountId,
            pocket_type: 'goal',
            target_amount: target.targetAmount,
            balance: 0,
            color: target.color,
            icon: target.icon || 'piggy-bank',
          }
        : {
            user_id: user.id,
            name: target.name,
            type: target.accountType,
            parent_account_id: null,
            pocket_type: 'main',
            balance: target.initialBalance,
            color: target.color,
            icon: ACCOUNT_ICON_BY_TYPE[target.accountType],
          };

      const { data: createdAcc, error: insertErr } = await supabase
        .from('accounts')
        .insert(insertPayload)
        .select('id')
        .single();

      if (insertErr || !createdAcc?.id) {
        return {
          status: 'error',
          errorText: insertErr?.message ?? 'Gagal membuat rekening atau tabungan baru.',
        };
      }

      resolvedNewAccountId = createdAcc.id;
      let projectedBal = target.isPocket ? 0 : target.initialBalance;

      if (target.isPocket) {
        await saveSavingsMeta(createdAcc.id, {
          purposeLabel: target.purposeLabel || target.name,
          icon: target.icon || 'piggy-bank',
          targetDate: target.targetDate ?? null,
        });

        if (target.initialBalance > 0 && target.parentAccountId) {
          const { data: allocTxId, error: allocErr } = await supabase.rpc('record_transaction', {
            p_type: 'transfer',
            p_amount: target.initialBalance,
            p_account_id: target.parentAccountId,
            p_to_account_id: createdAcc.id,
            p_category_id: null,
            p_is_operational: false,
            p_note: `Alokasi Awal ${target.name}`,
            p_transaction_date: new Date().toISOString(),
            p_admin_fee: 0,
            p_pass_through_expense: false,
          });
          if (allocErr || !allocTxId) {
            await supabase
              .from('accounts')
              .delete()
              .eq('id', createdAcc.id)
              .eq('user_id', user.id);
            await saveSavingsMeta(createdAcc.id, null);
            return {
              status: 'error',
              errorText: allocErr?.message ?? 'Gagal mengalokasikan saldo awal tabungan.',
            };
          }
          preCreatedTxIds.push(allocTxId);
          projectedBal = target.initialBalance;
        }
      }

      createdAccountInfo = {
        id: createdAcc.id,
        name: target.name,
        isPocket: target.isPocket,
        projectedBalance: projectedBal,
      };
    }

    if (
      (validated.intent === 'create_account' && validated.transactions.length === 0) ||
      (validated.intent === 'create_transactions' && validated.transactions.length === 0 && createdAccountInfo)
    ) {
      emitDataChanged();
      return {
        status: 'executed',
        createdAccountInfo,
        ...(preCreatedTxIds.length > 0 ? { createdIds: preCreatedTxIds } : {}),
      };
    }

    if (validated.intent === 'create_transactions') {
      const createdIds: string[] = [...preCreatedTxIds];
      let newAccProjectedBalance = createdAccountInfo?.projectedBalance ?? 0;

      for (const tx of validated.transactions) {
        const boundAccountId =
          tx.accountId === NEW_ACCOUNT_SENTINEL && resolvedNewAccountId
            ? resolvedNewAccountId
            : tx.accountId;
        const boundToAccountId =
          tx.toAccountId === NEW_ACCOUNT_SENTINEL && resolvedNewAccountId
            ? resolvedNewAccountId
            : tx.toAccountId;

        const { data: newId, error: rpcErr } = await supabase.rpc('record_transaction', {
          p_type: tx.type,
          p_amount: tx.amount,
          p_account_id: boundAccountId,
          p_to_account_id: tx.type === 'transfer' ? boundToAccountId : null,
          p_category_id: tx.type === 'transfer' ? null : tx.categoryId,
          p_is_operational: tx.isOperational,
          p_note: tx.note,
          p_transaction_date: tx.transactionDate,
          p_admin_fee: 0,
          p_pass_through_expense: false,
        });

        if (rpcErr || !newId) {
          for (const prevId of [...createdIds].reverse()) {
            await supabase.rpc('delete_transaction_and_revert', { p_transaction_id: prevId });
          }
          if (createdIds.length > 0 || createdAccountInfo) emitDataChanged();
          return {
            status: 'error',
            errorText: rpcErr?.message ?? 'Gagal menyimpan transaksi ke database.',
            createdAccountInfo,
          };
        }

        createdIds.push(newId);
        if (resolvedNewAccountId) {
          if (tx.type === 'income' && boundAccountId === resolvedNewAccountId) {
            newAccProjectedBalance += tx.amount;
          } else if (tx.type === 'expense' && boundAccountId === resolvedNewAccountId) {
            newAccProjectedBalance -= tx.amount;
          } else if (tx.type === 'transfer') {
            if (boundAccountId === resolvedNewAccountId) newAccProjectedBalance -= tx.amount;
            if (boundToAccountId === resolvedNewAccountId) newAccProjectedBalance += tx.amount;
          }
        }
      }

      if (createdAccountInfo) {
        createdAccountInfo = {
          ...createdAccountInfo,
          projectedBalance: newAccProjectedBalance,
        };
      }

      emitDataChanged();
      return { status: 'executed', createdIds, createdAccountInfo };
    }

    if (validated.intent === 'edit_transaction' && validated.editTarget && validated.transactions[0]) {
      const snapshot = validated.editTarget;
      const next = validated.transactions[0];
      const { error: rpcErr } = await supabase.rpc('update_transaction_and_adjust', {
        p_transaction_id: snapshot.id,
        p_type: next.type,
        p_amount: next.amount,
        p_account_id: next.accountId,
        p_to_account_id: next.type === 'transfer' ? next.toAccountId : null,
        p_category_id: next.type === 'transfer' ? null : next.categoryId,
        p_is_operational: next.isOperational,
        p_note: next.note,
        p_transaction_date: next.transactionDate,
      });

      if (rpcErr) {
        return { status: 'error', errorText: rpcErr.message };
      }
      emitDataChanged();
      return { status: 'executed', previousTxSnapshot: snapshot };
    }

    if (validated.intent === 'reconcile_balance' && validated.reconcileTarget) {
      const target = validated.reconcileTarget;
      const { data: diffVal, error: rpcErr } = await supabase.rpc('reconcile_account_balance', {
        p_account_id: target.accountId,
        p_actual_balance: target.actualBalance,
        p_note: target.note,
      });
      if (rpcErr) {
        return { status: 'error', errorText: rpcErr.message };
      }

      let insertedTxId: string | null = null;
      if (Number(diffVal) !== 0) {
        const { data: latestRow } = await supabase
          .from('transactions')
          .select('id')
          .eq('account_id', target.accountId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        insertedTxId = latestRow?.id ?? null;
      }

      emitDataChanged();
      return {
        status: 'executed',
        reconcileUndo: {
          accountId: target.accountId,
          previousBalance: target.currentBalance,
          insertedTxId,
        },
      };
    }

    return { status: 'error', errorText: 'Aksi tidak didukung.' };
  }

  function updateMessageAction(msgId: string, updater: (prev: ActionState) => ActionState) {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId && m.action ? { ...m, action: updater(m.action) } : m)),
    );
  }

  function handleRemoveDraftTx(msgId: string, removeIdx: number) {
    updateMessageAction(msgId, (prev) => {
      const remaining = prev.result.transactions.filter((_, idx) => idx !== removeIdx);
      if (remaining.length === 0 && !prev.result.newAccount) {
        return {
          ...prev,
          status: 'cancelled',
          result: { ...prev.result, transactions: [] },
        };
      }
      return {
        ...prev,
        result: { ...prev.result, transactions: remaining },
      };
    });
  }

  async function handleConfirmDraft(msgId: string) {
    const targetMsg = messages.find((m) => m.id === msgId);
    if (!targetMsg?.action || targetMsg.action.busy) return;

    const actionSnapshot = targetMsg.action;
    updateMessageAction(msgId, (a) => ({ ...a, busy: true, errorText: undefined }));

    const outcome = await executeValidatedAction(actionSnapshot.result);
    updateMessageAction(msgId, (a) => ({
      ...a,
      busy: false,
      status: outcome.status,
      errorText: outcome.errorText,
      createdIds: outcome.createdIds,
      createdAccountInfo: outcome.createdAccountInfo,
      previousTxSnapshot: outcome.previousTxSnapshot,
      reconcileUndo: outcome.reconcileUndo,
    }));
  }

  function handleCancelDraft(msgId: string) {
    updateMessageAction(msgId, (a) => ({ ...a, status: 'cancelled' }));
  }

  async function handleUndoExecution(msgId: string) {
    const targetMsg = messages.find((m) => m.id === msgId);
    if (!targetMsg?.action || targetMsg.action.status !== 'executed' || targetMsg.action.busy) {
      return;
    }

    const action = targetMsg.action;
    updateMessageAction(msgId, (a) => ({ ...a, busy: true, errorText: undefined }));

    if (action.createdIds && action.createdIds.length > 0) {
      for (const txId of [...action.createdIds].reverse()) {
        const { error: err } = await supabase.rpc('delete_transaction_and_revert', {
          p_transaction_id: txId,
        });
        if (err) {
          updateMessageAction(msgId, (a) => ({ ...a, busy: false, errorText: err.message }));
          return;
        }
      }
      emitDataChanged();
      updateMessageAction(msgId, (a) => ({ ...a, busy: false, status: 'undone' }));
      return;
    }

    if (action.previousTxSnapshot) {
      const snap = action.previousTxSnapshot;
      const { error: err } = await supabase.rpc('update_transaction_and_adjust', {
        p_transaction_id: snap.id,
        p_type: snap.type,
        p_amount: snap.amount,
        p_account_id: snap.account_id,
        p_to_account_id: snap.to_account_id,
        p_category_id: snap.category_id,
        p_is_operational: snap.is_operational,
        p_note: snap.note,
        p_transaction_date: snap.transaction_date,
      });
      if (err) {
        updateMessageAction(msgId, (a) => ({ ...a, busy: false, errorText: err.message }));
        return;
      }
      emitDataChanged();
      updateMessageAction(msgId, (a) => ({ ...a, busy: false, status: 'undone' }));
      return;
    }

    if (action.reconcileUndo) {
      const undoInfo = action.reconcileUndo;
      if (undoInfo.insertedTxId) {
        const { error: err } = await supabase.rpc('delete_transaction_and_revert', {
          p_transaction_id: undoInfo.insertedTxId,
        });
        if (err) {
          updateMessageAction(msgId, (a) => ({ ...a, busy: false, errorText: err.message }));
          return;
        }
      } else {
        const { error: err } = await supabase.rpc('reconcile_account_balance', {
          p_account_id: undoInfo.accountId,
          p_actual_balance: undoInfo.previousBalance,
          p_note: 'Batal Penyesuaian Saldo',
        });
        if (err) {
          updateMessageAction(msgId, (a) => ({ ...a, busy: false, errorText: err.message }));
          return;
        }
      }
      emitDataChanged();
      updateMessageAction(msgId, (a) => ({ ...a, busy: false, status: 'undone' }));
    }
  }

  function openManualEditForTx(tx: ValidatedAiTransaction, idx: number, action: ActionState) {
    const resolvedFromId =
      tx.accountId === NEW_ACCOUNT_SENTINEL && action.createdAccountInfo
        ? action.createdAccountInfo.id
        : tx.accountId;
    const resolvedToId =
      tx.toAccountId === NEW_ACCOUNT_SENTINEL && action.createdAccountInfo
        ? action.createdAccountInfo.id
        : tx.toAccountId;

    if (action.status === 'executed') {
      const createdId = action.createdIds?.[idx] ?? action.result.editTarget?.id;
      const liveTx = createdId ? transactions.find((t) => t.id === createdId) : undefined;
      if (liveTx) {
        setEditingTxModal(liveTx);
        return;
      }
      if (createdId && user) {
        setEditingTxModal({
          id: createdId,
          user_id: user.id,
          type: tx.type,
          amount: tx.amount,
          account_id: resolvedFromId,
          to_account_id: resolvedToId,
          category_id: tx.categoryId,
          is_operational: tx.isOperational,
          note: tx.note,
          source: 'web',
          external_ref_id: null,
          transaction_date: tx.transactionDate,
          created_at: new Date().toISOString(),
        });
        return;
      }
    }

    setPrefillTxModal({
      type: tx.type,
      amount: tx.amount,
      accountId: resolvedFromId === NEW_ACCOUNT_SENTINEL ? undefined : resolvedFromId,
      toAccountId:
        resolvedToId && resolvedToId !== NEW_ACCOUNT_SENTINEL ? resolvedToId : undefined,
      categoryId: tx.categoryId,
      note: tx.note,
      isOperational: tx.isOperational,
    });
  }

  function prefillReconcileInput(accountName: string) {
    setInput(`Sesuaikan saldo ${accountName} jadi `);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }

  async function handleSend(overrideText?: string) {
    const textToSend = (overrideText ?? input).trim();
    const attachedList = overrideText ? [] : pendingImages;

    if ((!textToSend && attachedList.length === 0) || sending) return;

    const userMsg: ChatMessage = {
      id: makeMessageId(),
      role: 'user',
      text:
        textToSend ||
        (attachedList.length > 1
          ? `(Mengirim ${attachedList.length} screenshot transaksi)`
          : '(Mengirim gambar transaksi)'),
      createdAt: new Date().toISOString(),
      imageCount: attachedList.length,
      imagePreviewUrls: attachedList.map((img) => img.previewUrl),
    };

    const historyPayload = messages
      .filter((m) => !m.isError && m.action?.status !== 'error')
      .slice(-8)
      .map((m) => ({
        role: m.role,
        text: m.text,
      }));

    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) {
      setInput('');
      setPendingImages([]);
      setAttachmentNotice(null);
    }
    setSending(true);

    try {
      const response = await fetch('/api/ai-copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: textToSend,
          images:
            attachedList.length > 0
              ? attachedList.map((img) => ({ base64: img.base64, mimeType: img.mimeType }))
              : undefined,
          history: historyPayload,
          context: buildContextSnapshot(),
        }),
      });

      const body = (await response.json().catch(() => ({}))) as AiModelResponse & {
        error?: string;
      };

      if (!response.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            role: 'assistant',
            text: body.error || 'Terjadi kendala menghubungi layanan AI.',
            createdAt: new Date().toISOString(),
            isError: true,
          },
        ]);
        setSending(false);
        return;
      }

      const validated = validateAiCopilotResponse(body, accounts, categories, transactions);
      const isMutationIntent =
        (validated.intent === 'create_transactions' && validated.transactions.length > 0) ||
        (validated.intent === 'create_account' && Boolean(validated.newAccount)) ||
        (validated.intent === 'create_category' && Boolean(validated.newCategory)) ||
        (validated.intent === 'edit_transaction' &&
          validated.transactions.length > 0 &&
          Boolean(validated.editTarget)) ||
        (validated.intent === 'reconcile_balance' && Boolean(validated.reconcileTarget));

      if (!isMutationIntent) {
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            role: 'assistant',
            text: validated.reply,
            createdAt: new Date().toISOString(),
            isError: Boolean(validated.validationError),
            action:
              validated.intent === 'needs_clarification'
                ? { result: validated, status: 'draft' }
                : undefined,
          },
        ]);
        setSending(false);
        return;
      }

      const mustConfirm = execMode === 'confirm' || validated.requiresConfirmation;
      if (mustConfirm) {
        setMessages((prev) => [
          ...prev,
          {
            id: makeMessageId(),
            role: 'assistant',
            text: validated.reply,
            createdAt: new Date().toISOString(),
            action: {
              result: validated,
              status: 'draft',
            },
          },
        ]);
        setSending(false);
        return;
      }

      // Auto-execute safe validated commands immediately with 1-tap Undo receipt.
      const execOutcome = await executeValidatedAction(validated);
      setMessages((prev) => [
        ...prev,
        {
          id: makeMessageId(),
          role: 'assistant',
          text:
            execOutcome.status === 'executed'
              ? validated.reply
              : (execOutcome.errorText ?? 'Gagal mencatat transaksi.'),
          createdAt: new Date().toISOString(),
          isError: execOutcome.status === 'error',
          action: {
            result: validated,
            status: execOutcome.status,
            errorText: execOutcome.errorText,
            createdIds: execOutcome.createdIds,
            createdAccountInfo: execOutcome.createdAccountInfo,
            previousTxSnapshot: execOutcome.previousTxSnapshot,
            reconcileUndo: execOutcome.reconcileUndo,
          },
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: makeMessageId(),
          role: 'assistant',
          text: 'Koneksi ke endpoint Asisten AI terputus. Periksa jaringan Anda lalu coba lagi.',
          createdAt: new Date().toISOString(),
          isError: true,
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  async function handleFilesPicked(files: FileList | File[]) {
    const incoming = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (incoming.length === 0) return;

    const remainingSlots = MAX_IMAGES - pendingImages.length;
    if (remainingSlots <= 0) {
      setAttachmentNotice(`Maksimal ${MAX_IMAGES} screenshot per pesan.`);
      return;
    }

    const toProcess = incoming.slice(0, remainingSlots);
    const skippedCount = incoming.length - toProcess.length;

    try {
      const compressedList = await Promise.all(toProcess.map((file) => compressImageToJpeg(file)));
      setPendingImages((prev) => [...prev, ...compressedList].slice(0, MAX_IMAGES));
      setAttachmentNotice(
        skippedCount > 0
          ? `Maksimal ${MAX_IMAGES} gambar per pesan (${skippedCount} gambar tambahan dilewati).`
          : null,
      );
    } catch {
      setAttachmentNotice('Sebagian gambar gagal dibaca. Gunakan format PNG, JPG, atau WebP.');
    }
  }

  async function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const blobs: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) blobs.push(blob);
      }
    }
    if (blobs.length > 0) {
      e.preventDefault();
      await handleFilesPicked(blobs);
    }
  }

  function handleToggleVoice() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = 'id-ID';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        inputRef.current?.focus();
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  function handleSubmitForm(e: FormEvent) {
    e.preventDefault();
    void handleSend();
  }

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-copilot-title"
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-stretch sm:justify-end"
        onClick={onClose}
      >
        <aside
          onClick={(e) => e.stopPropagation()}
          className="w-full h-[90dvh] rounded-t-3xl border-t sm:border-t-0 sm:border-l sm:rounded-none sm:w-[420px] sm:max-w-[88vw] lg:w-[450px] sm:h-[100dvh] bg-surface border-hairline shadow-2xl flex flex-col overflow-hidden pb-[env(safe-area-inset-bottom)]"
        >
          {/* Mobile Drag Handle */}
          <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
            <div className="w-10 h-1 rounded-full bg-hairline" aria-hidden="true" />
          </div>

          {/* Drawer Header */}
          <div className="px-3 sm:px-4 py-2.5 border-b border-hairline space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-8 h-8 rounded-xl bg-income/12 border border-income/30 text-income flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 id="ai-copilot-title" className="text-sm font-semibold text-primary truncate">
                    Asisten AI
                  </h2>
                  <p className="text-[11px] text-muted truncate">
                    Gemini 2.5 Flash • Multi-Struk 1600px
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setMessages([]);
                      try {
                        sessionStorage.removeItem(CHAT_STORAGE_KEY);
                      } catch {
                        // Ignore.
                      }
                    }}
                    aria-label="Reset riwayat chat"
                    title="Reset obrolan"
                    className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Tutup Asisten AI"
                  className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Execution Mode Switcher */}
            <div
              role="group"
              aria-label="Mode eksekusi transaksi AI"
              className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline"
            >
              {(
                [
                  { key: 'auto', label: 'Otomatis + Undo' },
                  { key: 'confirm', label: 'Konfirmasi Dulu' },
                ] as const
              ).map(({ key, label }) => {
                const active = execMode === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setExecMode(key)}
                    className={`min-h-[36px] px-2 rounded-lg text-[11px] font-semibold transition-all duration-150 cursor-pointer ${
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
          </div>

          {/* Scrollable Message Thread */}
          <div ref={chatScrollRef} className="flex-1 overflow-y-auto px-3 sm:px-4 py-3 space-y-2.5">
            {messages.length === 0 ? (
              <div className="space-y-3 py-1">
                <div className="rounded-2xl bg-surface-alt border border-hairline p-3 sm:p-4 space-y-1.5">
                  <p className="text-xs font-semibold text-primary">
                    Catat transaksi, Tabunganku, atau baca hingga 3 screenshot mutasi
                  </p>
                  <p className="text-[11px] sm:text-xs text-muted leading-relaxed">
                    Setiap nominal, duplikat mutasi, rekening, dan kategori divalidasi langsung
                    terhadap data KasFlow Anda sebelum disimpan.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-muted px-0.5">
                    Contoh Cepat
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {starterPrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void handleSend(prompt)}
                        className="min-h-[34px] sm:min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] sm:text-xs font-medium text-primary hover:bg-pill transition-all duration-150 active:scale-[0.97] text-left cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const action = msg.action;
                const createdAccReceipt = action?.createdAccountInfo;
                const liveCreatedAcc = createdAccReceipt
                  ? accountMap[createdAccReceipt.id]
                  : undefined;
                const createdAccBalance = liveCreatedAcc
                  ? Number(liveCreatedAcc.balance)
                  : createdAccReceipt?.projectedBalance;
                const showNegativeAdjustBtn = Boolean(
                  action?.status === 'executed' &&
                    createdAccReceipt &&
                    !createdAccReceipt.isPocket &&
                    typeof createdAccBalance === 'number' &&
                    createdAccBalance < 0,
                );

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      msg.role === 'user' ? 'items-end' : 'items-start'
                    } space-y-1.5`}
                  >
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-income text-white dark:text-[#09090B] font-medium rounded-br-md'
                          : msg.isError
                            ? 'bg-expense/12 border border-expense/30 text-expense rounded-bl-md'
                            : 'bg-surface-alt border border-hairline text-primary rounded-bl-md'
                      }`}
                    >
                      {msg.imagePreviewUrls && msg.imagePreviewUrls.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {msg.imagePreviewUrls.map((url, idx) => (
                            <button
                              key={`${msg.id}-img-${idx}`}
                              type="button"
                              onClick={() => setLightboxUrl(url)}
                              aria-label={`Perbesar gambar ${idx + 1}`}
                              className="group relative rounded-xl overflow-hidden border border-black/15 cursor-zoom-in"
                            >
                              <img
                                src={url}
                                alt={`Lampiran struk ${idx + 1}`}
                                className="h-28 max-w-[140px] object-cover"
                              />
                              <span className="absolute bottom-1 right-1 w-5 h-5 rounded-md bg-black/60 text-white flex items-center justify-center opacity-85 group-hover:opacity-100">
                                <ZoomIn className="w-3 h-3" aria-hidden="true" />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {(!msg.imagePreviewUrls || msg.imagePreviewUrls.length === 0) &&
                        Boolean(msg.imageCount) && (
                          <span className="inline-block text-[10px] opacity-80 mb-1">
                            [{msg.imageCount} Lampiran Gambar]
                          </span>
                        )}
                      <p className="whitespace-pre-line">{msg.text}</p>
                    </div>

                    {/* Interactive Clarification Chips */}
                    {action?.result.intent === 'needs_clarification' &&
                      action.result.clarificationOptions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 max-w-[92%]">
                          {action.result.clarificationOptions.map((option) => (
                            <button
                              key={option}
                              type="button"
                              disabled={sending}
                              onClick={() => void handleSend(option)}
                              className="min-h-[38px] px-3 rounded-xl bg-surface border border-hairline text-xs font-medium text-primary hover:bg-pill hover:border-primary transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                            >
                              {option}
                            </button>
                          ))}
                        </div>
                      )}

                    {/* Structured Transaction / Reconcile / New Account / New Category Card */}
                    {action &&
                      (action.result.transactions.length > 0 ||
                        Boolean(action.result.reconcileTarget) ||
                        Boolean(action.result.newAccount) ||
                        Boolean(action.result.newCategory)) && (
                        <div className="w-full max-w-[96%] rounded-2xl bg-surface border border-hairline shadow-card p-3.5 space-y-2.5">
                          {/* Status Header */}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-muted">
                              {action.result.newCategory
                                ? action.status === 'executed'
                                  ? 'Kategori Baru Ditambahkan'
                                  : action.status === 'cancelled'
                                    ? 'Draf Dibatalkan'
                                    : action.status === 'error'
                                      ? 'Gagal Membuat Kategori'
                                      : 'Konfirmasi Kategori Baru'
                                : action.result.newAccount && action.result.transactions.length > 0
                                  ? action.status === 'executed'
                                    ? 'Rekening & Mutasi Tersimpan'
                                    : action.status === 'undone'
                                      ? 'Transaksi Dibatalkan (Undo)'
                                      : action.status === 'cancelled'
                                        ? 'Draf Dibatalkan'
                                        : action.status === 'error'
                                          ? 'Gagal Menyimpan'
                                          : 'Konfirmasi Rekening & Transaksi'
                                  : action.result.newAccount
                                    ? action.status === 'executed'
                                      ? `${action.result.newAccount.isPocket ? 'Tabunganku' : 'Rekening'} Dibuat`
                                      : action.status === 'cancelled'
                                        ? 'Draf Dibatalkan'
                                        : action.status === 'error'
                                          ? 'Gagal Membuat Akun'
                                          : `Konfirmasi ${action.result.newAccount.isPocket ? 'Tabunganku' : 'Rekening'} Baru`
                                    : action.status === 'executed'
                                      ? 'Tersimpan ke KasFlow'
                                      : action.status === 'undone'
                                        ? 'Dibatalkan (Undo)'
                                        : action.status === 'cancelled'
                                          ? 'Draf Dibatalkan'
                                          : action.status === 'error'
                                            ? 'Gagal Menyimpan'
                                            : 'Konfirmasi Transaksi'}
                            </span>

                            {action.status === 'executed' && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-income/12 border border-income/30 text-income">
                                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                Sukses
                              </span>
                            )}
                            {action.status === 'undone' && (
                              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-pill border border-hairline text-muted">
                                Reverted
                              </span>
                            )}
                          </div>

                          {/* Batch Summary Header */}
                          {action.result.transactions.length > 1 && (
                            <div className="rounded-xl bg-pill/70 border border-hairline px-3 py-2 flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-primary font-mono tabular-nums">
                                {buildBatchSummaryText(action.result.transactions)}
                              </span>
                            </div>
                          )}

                          {/* Guardrail Warnings */}
                          {action.result.warningReasons.length > 0 &&
                            action.status === 'draft' && (
                              <div className="rounded-xl bg-transfer/12 border border-transfer/30 p-2.5 space-y-1">
                                {action.result.warningReasons.map((reason) => (
                                  <p
                                    key={reason}
                                    className="flex items-start gap-1.5 text-[11px] text-transfer font-medium leading-snug"
                                  >
                                    <AlertTriangle
                                      className="w-3.5 h-3.5 shrink-0 mt-0.5"
                                      aria-hidden="true"
                                    />
                                    <span>{reason}</span>
                                  </p>
                                ))}
                              </div>
                            )}

                          {/* Error inside Card */}
                          {action.errorText && (
                            <p className="text-[11px] text-expense bg-expense/10 border border-expense/25 rounded-lg px-2.5 py-1.5">
                              {action.errorText}
                            </p>
                          )}

                          {/* New Category Row */}
                          {action.result.newCategory && (
                            <div className="rounded-xl bg-surface-alt border border-hairline p-3 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                                  style={{
                                    color: action.result.newCategory.color,
                                    borderColor: `${action.result.newCategory.color}40`,
                                    backgroundColor: `${action.result.newCategory.color}14`,
                                  }}
                                >
                                  <CategoryIcon name={action.result.newCategory.icon} className="w-4 h-4" />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-primary truncate">
                                    {action.result.newCategory.name}
                                  </p>
                                  <p className="text-[10px] text-muted">
                                    Kategori{' '}
                                    {action.result.newCategory.categoryType === 'income'
                                      ? 'Pemasukan'
                                      : 'Pengeluaran'}
                                  </p>
                                </div>
                              </div>
                              <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-surface border border-hairline text-muted">
                                {action.result.newCategory.categoryType === 'income'
                                  ? 'Pemasukan'
                                  : 'Pengeluaran'}
                              </span>
                            </div>
                          )}

                          {/* New Account / Tabunganku Row */}
                          {action.result.newAccount && (
                            <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
                                    style={{
                                      color: action.result.newAccount.color,
                                      borderColor: `${action.result.newAccount.color}40`,
                                      backgroundColor: `${action.result.newAccount.color}14`,
                                    }}
                                  >
                                    <CategoryIcon
                                      name={action.result.newAccount.icon || (action.result.newAccount.isPocket ? 'piggy-bank' : 'landmark')}
                                      className="w-3.5 h-3.5"
                                    />
                                  </span>
                                  <div className="min-w-0">
                                    <span className="block text-xs font-semibold text-primary truncate">
                                      {action.result.newAccount.name}
                                    </span>
                                    {action.result.newAccount.purposeLabel && (
                                      <span className="inline-block text-[10px] font-medium text-muted">
                                        {action.result.newAccount.purposeLabel}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-surface border border-hairline text-muted">
                                  {action.result.newAccount.isPocket
                                    ? `Tabunganku · ${action.result.newAccount.parentAccountName ?? ''}`
                                    : ACCOUNT_TYPE_LABELS[action.result.newAccount.accountType]}
                                </span>
                              </div>

                              <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-hairline text-[11px]">
                                <div>
                                  <span className="block text-muted">
                                    {action.result.newAccount.isPocket ? 'Mode & Target' : 'Saldo Awal'}
                                  </span>
                                  <span className="font-mono tabular-nums font-semibold text-primary">
                                    {action.result.newAccount.isPocket
                                      ? action.result.newAccount.targetAmount
                                        ? formatIDR(action.result.newAccount.targetAmount)
                                        : 'Bebas Target'
                                      : formatIDR(action.result.newAccount.initialBalance)}
                                  </span>
                                </div>
                                <div className="text-right">
                                  <span className="block text-muted">
                                    {action.result.newAccount.isPocket &&
                                    action.result.newAccount.initialBalance > 0
                                      ? 'Alokasi Awal'
                                      : action.result.newAccount.targetDate
                                        ? 'Target Tanggal'
                                        : 'Warna Aksen'}
                                  </span>
                                  {action.result.newAccount.isPocket &&
                                  action.result.newAccount.initialBalance > 0 ? (
                                    <span className="font-mono tabular-nums font-semibold text-income">
                                      {formatIDR(action.result.newAccount.initialBalance)}
                                    </span>
                                  ) : action.result.newAccount.targetDate ? (
                                    <span className="font-mono text-primary">
                                      {action.result.newAccount.targetDate}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 font-mono text-primary">
                                      <span
                                        className="w-2.5 h-2.5 rounded-full inline-block"
                                        style={{ backgroundColor: action.result.newAccount.color }}
                                        aria-hidden="true"
                                      />
                                      {action.result.newAccount.color}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}

                          {/* Transaction Rows */}
                          {action.result.transactions.map((tx, idx) => {
                            const badgeClass =
                              tx.type === 'income'
                                ? 'bg-income/12 border-income/30 text-income'
                                : tx.type === 'expense'
                                  ? 'bg-expense/12 border-expense/30 text-expense'
                                  : 'bg-transfer/12 border-transfer/30 text-transfer';
                            const typeLabel =
                              tx.type === 'income'
                                ? 'Pemasukan'
                                : tx.type === 'expense'
                                  ? 'Pengeluaran'
                                  : 'Transfer';
                            const canRemoveRow =
                              action.status === 'draft' &&
                              action.result.transactions.length > 1 &&
                              !action.busy;

                            return (
                              <div
                                key={`${tx.accountId}-${idx}`}
                                className="rounded-xl bg-surface-alt border border-hairline p-2.5 space-y-1.5"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                    <span
                                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${badgeClass}`}
                                    >
                                      {typeLabel}
                                    </span>
                                    <span className="text-[11px] font-medium text-primary truncate">
                                      {tx.categoryName}
                                    </span>
                                    {tx.type !== 'transfer' && (
                                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface border border-hairline text-muted">
                                        {tx.isOperational ? 'Operasional' : 'Non-Op'}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1 shrink-0">
                                    <span className="text-xs font-bold font-mono tabular-nums text-primary">
                                      {formatIDR(tx.amount)}
                                    </span>
                                    {canRemoveRow && (
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveDraftTx(msg.id, idx)}
                                        aria-label={`Hapus transaksi ${tx.note}`}
                                        title="Hapus item ini"
                                        className="w-7 h-7 -mr-1 rounded-lg flex items-center justify-center text-muted hover:text-expense hover:bg-expense/10 transition-colors cursor-pointer"
                                      >
                                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center justify-between gap-2 text-[11px] text-muted flex-wrap">
                                  <span className="inline-flex items-center gap-1 min-w-0 flex-wrap">
                                    <span className="px-1.5 py-0.5 rounded bg-surface border border-hairline text-primary font-medium">
                                      {tx.accountName}
                                    </span>
                                    {tx.toAccountName && (
                                      <>
                                        <ArrowRight className="w-3 h-3 shrink-0" aria-hidden="true" />
                                        <span className="px-1.5 py-0.5 rounded bg-surface border border-hairline text-primary font-medium">
                                          {tx.toAccountName}
                                        </span>
                                      </>
                                    )}
                                  </span>

                                  <span className="inline-flex items-center gap-1 text-[10px] font-mono tabular-nums text-muted shrink-0">
                                    <CalendarClock className="w-3 h-3" aria-hidden="true" />
                                    {formatTxDateTimeBadge(tx.transactionDate)}
                                  </span>
                                </div>

                                {/* Full Unclipped Merchant Note */}
                                <p className="text-[11px] font-medium text-primary/90 break-words whitespace-normal leading-snug">
                                  {tx.note}
                                </p>
                              </div>
                            );
                          })}

                          {/* Reconcile Row */}
                          {action.result.reconcileTarget && (
                            <div className="rounded-xl bg-surface-alt border border-hairline p-2.5 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-pill border border-hairline text-primary">
                                  Rekonsiliasi
                                </span>
                                <span className="text-xs font-bold font-mono tabular-nums text-primary">
                                  {formatIDR(action.result.reconcileTarget.actualBalance)}
                                </span>
                              </div>
                              <p className="text-[11px] text-muted">
                                {action.result.reconcileTarget.accountName}:{' '}
                                {formatIDR(action.result.reconcileTarget.currentBalance)} →{' '}
                                {formatIDR(action.result.reconcileTarget.actualBalance)}
                              </p>
                            </div>
                          )}

                          {/* Card Action Buttons */}
                          {action.status === 'draft' && (
                            <div className="flex items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                disabled={action.busy}
                                onClick={() => void handleConfirmDraft(msg.id)}
                                className="flex-1 min-h-[40px] rounded-xl bg-income text-white dark:text-[#09090B] text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                              >
                                {action.busy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                )}
                                <span>
                                  {action.result.transactions.length > 1
                                    ? 'Simpan Semua'
                                    : action.result.newAccount || action.result.newCategory
                                      ? 'Buat Sekarang'
                                      : 'Simpan'}
                                </span>
                              </button>

                              {action.result.transactions.length === 1 && (
                                <button
                                  type="button"
                                  disabled={action.busy}
                                  onClick={() =>
                                    openManualEditForTx(
                                      action.result.transactions[0],
                                      0,
                                      action,
                                    )
                                  }
                                  aria-label="Edit manual sebelum simpan"
                                  className="min-h-[40px] px-3 rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-primary inline-flex items-center gap-1 hover:bg-pill cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Edit</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={action.busy}
                                onClick={() => handleCancelDraft(msg.id)}
                                className="min-h-[40px] px-3 rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-muted hover:text-primary cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          )}

                          {action.status === 'executed' &&
                            ((action.createdIds && action.createdIds.length > 0) ||
                              Boolean(action.previousTxSnapshot) ||
                              Boolean(action.reconcileUndo)) && (
                              <div className="flex items-center gap-2 pt-0.5">
                                <button
                                  type="button"
                                  disabled={action.busy}
                                  onClick={() => void handleUndoExecution(msg.id)}
                                  className="flex-1 min-h-[40px] rounded-xl bg-surface-alt border border-hairline text-xs font-semibold text-expense inline-flex items-center justify-center gap-1.5 hover:bg-expense/10 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                                >
                                  {action.busy ? (
                                    <Loader2
                                      className="w-3.5 h-3.5 animate-spin"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  )}
                                  <span>Batalkan (Undo)</span>
                                </button>

                                {action.result.transactions.length === 1 && (
                                  <button
                                    type="button"
                                    disabled={action.busy}
                                    onClick={() =>
                                      openManualEditForTx(
                                        action.result.transactions[0],
                                        0,
                                        action,
                                      )
                                    }
                                    className="min-h-[40px] px-3 rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-primary inline-flex items-center gap-1.5 hover:bg-pill cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>
                                )}
                              </div>
                            )}

                          {/* Negative Balance Quick-Adjust Chip on Newly Created Account */}
                          {showNegativeAdjustBtn && createdAccReceipt && (
                            <button
                              type="button"
                              onClick={() => prefillReconcileInput(createdAccReceipt.name)}
                              className="w-full min-h-[40px] px-3 rounded-xl bg-transfer/12 border border-transfer/35 text-transfer text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-transfer/20 transition-colors cursor-pointer"
                            >
                              <Scale className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              <span>Sesuaikan Saldo Riil {createdAccReceipt.name}</span>
                            </button>
                          )}
                        </div>
                      )}
                  </div>
                );
              })
            )}

            {sending && (
              <div className="flex items-center gap-2 text-xs text-muted px-1 py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-income" aria-hidden="true" />
                <span>Memvalidasi &amp; memproses...</span>
              </div>
            )}
          </div>

          {/* Pending Compressed Images Strip (Up to 3) */}
          {(pendingImages.length > 0 || attachmentNotice) && (
            <div className="px-4 py-2 border-t border-hairline bg-surface-alt space-y-1.5 shrink-0">
              {attachmentNotice && (
                <p className="text-[11px] text-transfer font-medium">{attachmentNotice}</p>
              )}
              {pendingImages.length > 0 && (
                <div className="space-y-1">
                  <div className="flex items-center gap-2 overflow-x-auto py-0.5">
                    {pendingImages.map((img, idx) => (
                      <div key={img.id} className="relative shrink-0">
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(img.previewUrl)}
                          aria-label={`Perbesar pratinjau gambar ${idx + 1}`}
                          className="block rounded-xl overflow-hidden border border-hairline cursor-zoom-in"
                        >
                          <img
                            src={img.previewUrl}
                            alt={`Pratinjau gambar ${idx + 1}`}
                            className="w-14 h-14 object-cover"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingImages((prev) => prev.filter((item) => item.id !== img.id));
                            setAttachmentNotice(null);
                          }}
                          aria-label={`Hapus gambar ${idx + 1}`}
                          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-surface border border-hairline shadow-card text-muted hover:text-expense flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-muted">
                    {pendingImages.length}/{MAX_IMAGES} gambar siap dikirim • Terkompresi 1600px JPEG
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Multimodal Input Composer */}
          <form
            onSubmit={handleSubmitForm}
            className="p-2.5 sm:p-4 border-t border-hairline bg-surface shrink-0"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  void handleFilesPicked(e.target.files);
                }
                e.target.value = '';
              }}
            />

            <div className="flex items-end gap-1.5 rounded-2xl bg-surface-alt border border-hairline p-1.5 focus-within:border-primary transition-colors">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={sending || pendingImages.length >= MAX_IMAGES}
                aria-label="Lampirkan foto struk atau screenshot"
                title="Unggah hingga 3 screenshot struk / mutasi m-banking"
                className="min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface transition-colors disabled:opacity-50 shrink-0 cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              </button>

              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => void handlePaste(e)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="Tulis transaksi atau tempel struk..."
                aria-label="Pesan untuk Asisten AI"
                className="flex-1 min-w-0 max-h-28 min-h-[44px] py-2.5 px-1.5 leading-normal bg-transparent text-xs sm:text-sm text-primary placeholder:text-muted/60 placeholder:truncate resize-none focus:outline-none"
              />

              {speechSupported && (
                <button
                  type="button"
                  onClick={handleToggleVoice}
                  disabled={sending}
                  aria-label={listening ? 'Hentikan dikte suara' : 'Dikte suara Bahasa Indonesia'}
                  className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                    listening
                      ? 'bg-expense/15 text-expense animate-pulse'
                      : 'text-muted hover:text-primary hover:bg-surface'
                  }`}
                >
                  {listening ? (
                    <MicOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Mic className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              )}

              <button
                type="submit"
                disabled={sending || (!input.trim() && pendingImages.length === 0)}
                aria-label="Kirim ke Asisten AI"
                className="min-h-[44px] min-w-[44px] rounded-xl bg-income text-white dark:text-[#09090B] flex items-center justify-center hover:opacity-90 active:scale-[0.97] transition-all disabled:opacity-40 shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </form>
        </aside>
      </div>

      {/* Fullscreen Image Lightbox Overlay */}
      {lightboxUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Zoom Gambar Struk"
          className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            aria-label="Tutup Zoom Gambar"
            className="fixed top-4 right-4 min-h-[44px] min-w-[44px] rounded-full bg-white/15 border border-white/25 text-white flex items-center justify-center hover:bg-white/25 cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
          <img
            src={lightboxUrl}
            alt="Zoom Gambar Struk"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}

      {editingTxModal && (
        <QuickTransactionModal
          open={Boolean(editingTxModal)}
          editingTransaction={editingTxModal}
          onClose={() => setEditingTxModal(null)}
        />
      )}

      {prefillTxModal && (
        <QuickTransactionModal
          open={Boolean(prefillTxModal)}
          prefill={prefillTxModal}
          onClose={() => setPrefillTxModal(null)}
        />
      )}
    </>
  );
}
