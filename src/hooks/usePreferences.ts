import { useCallback, useEffect, useState } from 'react';
import {
  DATA_CHANGED_EVENT,
  emitDataChanged,
  isSupabaseConfigured,
  supabase,
  type SavingsPurposeMeta,
} from '../lib/supabase';
import { useAuth } from './useAuth';

export type { SavingsPurposeMeta } from '../lib/supabase';

export const DISPLAY_NAME_KEY = 'kasflow_display_name';
export const MONTHLY_BUDGET_KEY = 'kasflow_monthly_budget';
export const CATEGORY_BUDGETS_KEY = 'kasflow_category_budgets';
export const RECURRING_BILLS_KEY = 'kasflow_recurring_bills';
export const RECEIVABLES_KEY = 'kasflow_receivables';
export const SAVINGS_META_KEY = 'kasflow_savings_meta';

export interface RecurringBill {
  id: string;
  name: string;
  amount: number;
  dueDay: number;
  accountId: string;
  categoryId: string | null;
}

export interface ReceivableItem {
  id: string;
  personName: string;
  amount: number;
  note: string;
  createdAt: string;
  settled: boolean;
}

export interface KasflowPrefs {
  displayName: string;
  monthlyBudget: number;
  categoryBudgets: Record<string, number>;
  recurringBills: RecurringBill[];
  receivables: ReceivableItem[];
  savingsMeta: Record<string, SavingsPurposeMeta>;
}

function isPlaceholderDisplayName(name?: string | null): boolean {
  const trimmed = name?.trim() ?? '';
  return !trimmed || trimmed.toLowerCase() === 'pengguna';
}

function isLocalTempEmail(email?: string | null): boolean {
  const lower = email?.toLowerCase() ?? '';
  return Boolean(lower && (lower.startsWith('owner_') || lower.endsWith('@kasflow.local')));
}

export function resolveDisplayName(email?: string | null, savedName?: string | null): string {
  const trimmed = savedName?.trim();
  if (trimmed && !isPlaceholderDisplayName(trimmed)) return trimmed;
  if (!email || isLocalTempEmail(email)) return 'Peds';
  return email.split('@')[0];
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeCategoryBudgets(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) clean[key] = Math.trunc(num);
  }
  return clean;
}

function sanitizeBills(raw: unknown): RecurringBill[] {
  if (!Array.isArray(raw)) return [];
  const list: RecurringBill[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<RecurringBill>;
    const amount = Number(obj.amount);
    const dueDay = Math.min(31, Math.max(1, Math.trunc(Number(obj.dueDay) || 1)));
    if (typeof obj.name === 'string' && obj.name.trim() && Number.isFinite(amount) && amount > 0) {
      list.push({
        id: typeof obj.id === 'string' && obj.id ? obj.id : generateId(),
        name: obj.name.trim(),
        amount: Math.trunc(amount),
        dueDay,
        accountId: typeof obj.accountId === 'string' ? obj.accountId : '',
        categoryId: typeof obj.categoryId === 'string' && obj.categoryId ? obj.categoryId : null,
      });
    }
  }
  return list;
}

function sanitizeReceivables(raw: unknown): ReceivableItem[] {
  if (!Array.isArray(raw)) return [];
  const list: ReceivableItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ReceivableItem>;
    const amount = Number(obj.amount);
    if (
      typeof obj.personName === 'string' &&
      obj.personName.trim() &&
      Number.isFinite(amount) &&
      amount > 0
    ) {
      list.push({
        id: typeof obj.id === 'string' && obj.id ? obj.id : generateId(),
        personName: obj.personName.trim(),
        amount: Math.trunc(amount),
        note: typeof obj.note === 'string' ? obj.note : '',
        createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
        settled: Boolean(obj.settled),
      });
    }
  }
  return list;
}

function sanitizeSavingsMeta(raw: unknown): Record<string, SavingsPurposeMeta> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, SavingsPurposeMeta> = {};
  for (const [accId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!accId || !val || typeof val !== 'object') continue;
    const obj = val as Partial<SavingsPurposeMeta>;
    const purposeLabel = typeof obj.purposeLabel === 'string' ? obj.purposeLabel.trim() : '';
    if (!purposeLabel) continue;
    clean[accId] = {
      purposeLabel,
      icon: typeof obj.icon === 'string' && obj.icon.trim() ? obj.icon.trim() : 'piggy-bank',
      targetDate:
        typeof obj.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(obj.targetDate.trim())
          ? obj.targetDate.trim().slice(0, 10)
          : null,
      note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
    };
  }
  return clean;
}

function readLocalPrefs(): KasflowPrefs {
  try {
    const displayName = localStorage.getItem(DISPLAY_NAME_KEY)?.trim() ?? '';
    const rawBudget = localStorage.getItem(MONTHLY_BUDGET_KEY);
    const budgetNum = rawBudget ? Number(rawBudget) : 0;
    const monthlyBudget = Number.isFinite(budgetNum) && budgetNum > 0 ? Math.trunc(budgetNum) : 0;
    const rawCatBudgets = localStorage.getItem(CATEGORY_BUDGETS_KEY);
    const categoryBudgets = rawCatBudgets ? sanitizeCategoryBudgets(JSON.parse(rawCatBudgets)) : {};
    const rawBills = localStorage.getItem(RECURRING_BILLS_KEY);
    const recurringBills = rawBills ? sanitizeBills(JSON.parse(rawBills)) : [];
    const rawRec = localStorage.getItem(RECEIVABLES_KEY);
    const receivables = rawRec ? sanitizeReceivables(JSON.parse(rawRec)) : [];
    const rawSavingsMeta = localStorage.getItem(SAVINGS_META_KEY);
    const savingsMeta = rawSavingsMeta ? sanitizeSavingsMeta(JSON.parse(rawSavingsMeta)) : {};
    return { displayName, monthlyBudget, categoryBudgets, recurringBills, receivables, savingsMeta };
  } catch {
    return {
      displayName: '',
      monthlyBudget: 0,
      categoryBudgets: {},
      recurringBills: [],
      receivables: [],
      savingsMeta: {},
    };
  }
}

function writeLocalPrefs(prefs: KasflowPrefs): void {
  try {
    if (prefs.displayName) localStorage.setItem(DISPLAY_NAME_KEY, prefs.displayName);
    else localStorage.removeItem(DISPLAY_NAME_KEY);

    if (prefs.monthlyBudget > 0) localStorage.setItem(MONTHLY_BUDGET_KEY, String(prefs.monthlyBudget));
    else localStorage.removeItem(MONTHLY_BUDGET_KEY);

    if (Object.keys(prefs.categoryBudgets).length > 0) {
      localStorage.setItem(CATEGORY_BUDGETS_KEY, JSON.stringify(prefs.categoryBudgets));
    } else {
      localStorage.removeItem(CATEGORY_BUDGETS_KEY);
    }

    if (prefs.recurringBills.length > 0) {
      localStorage.setItem(RECURRING_BILLS_KEY, JSON.stringify(prefs.recurringBills));
    } else {
      localStorage.removeItem(RECURRING_BILLS_KEY);
    }

    if (prefs.receivables.length > 0) {
      localStorage.setItem(RECEIVABLES_KEY, JSON.stringify(prefs.receivables));
    } else {
      localStorage.removeItem(RECEIVABLES_KEY);
    }

    if (Object.keys(prefs.savingsMeta).length > 0) {
      localStorage.setItem(SAVINGS_META_KEY, JSON.stringify(prefs.savingsMeta));
    } else {
      localStorage.removeItem(SAVINGS_META_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode errors gracefully.
  }
}

// Tracks last hydrated cloud metadata & previous user email per uid to avoid overwriting custom names on link.
let lastHydratedSignature = '';
let lastSeenAccount: { id: string; email?: string | null } | null = null;

export function usePreferences() {
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<KasflowPrefs>(() => readLocalPrefs());
  const [syncingPrefs, setSyncingPrefs] = useState(false);

  const syncFromStorage = useCallback(() => {
    setPrefs(readLocalPrefs());
  }, []);

  useEffect(() => {
    window.addEventListener(DATA_CHANGED_EVENT, syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    return () => {
      window.removeEventListener(DATA_CHANGED_EVENT, syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, [syncFromStorage]);

  // Preserve default 'Peds' custom name when a temp @kasflow.local session links a permanent email,
  // unless displayName was explicitly 'Pengguna'.
  useEffect(() => {
    if (!user) {
      lastSeenAccount = null;
      return;
    }

    const prev = lastSeenAccount;
    lastSeenAccount = { id: user.id, email: user.email };

    if (prev && prev.id === user.id && isLocalTempEmail(prev.email) && !isLocalTempEmail(user.email)) {
      const local = readLocalPrefs();
      if (!local.displayName.trim()) {
        const preserved = { ...local, displayName: 'Peds' };
        writeLocalPrefs(preserved);
        setPrefs(preserved);
        emitDataChanged();
      }
    }
  }, [user]);

  // Hydrate preferences from Supabase user_metadata.kasflow_prefs & savings_meta on login / session refresh.
  useEffect(() => {
    const cloudRaw = user?.user_metadata?.kasflow_prefs as Partial<KasflowPrefs> | undefined;
    const cloudSavingsRaw = user?.user_metadata?.savings_meta;
    if (!user || (!cloudRaw && !cloudSavingsRaw)) return;

    const signature = `${user.id}:${JSON.stringify({ prefs: cloudRaw ?? null, savingsMeta: cloudSavingsRaw ?? null })}`;
    if (signature === lastHydratedSignature) return;
    lastHydratedSignature = signature;

    const local = readLocalPrefs();
    const safeCloud = cloudRaw && typeof cloudRaw === 'object' ? cloudRaw : {};
    const cloudName = typeof safeCloud.displayName === 'string' ? safeCloud.displayName.trim() : '';
    const mergedDisplayName = !isPlaceholderDisplayName(local.displayName)
      ? isPlaceholderDisplayName(cloudName)
        ? local.displayName
        : cloudName
      : cloudName || local.displayName;

    const mergedSavingsMeta =
      cloudSavingsRaw !== undefined || safeCloud.savingsMeta !== undefined
        ? {
            ...sanitizeSavingsMeta(safeCloud.savingsMeta),
            ...sanitizeSavingsMeta(cloudSavingsRaw),
          }
        : local.savingsMeta;

    const merged: KasflowPrefs = {
      displayName: mergedDisplayName,
      monthlyBudget:
        typeof safeCloud.monthlyBudget === 'number' && Number.isFinite(safeCloud.monthlyBudget)
          ? Math.max(0, Math.trunc(safeCloud.monthlyBudget))
          : local.monthlyBudget,
      categoryBudgets:
        safeCloud.categoryBudgets !== undefined
          ? sanitizeCategoryBudgets(safeCloud.categoryBudgets)
          : local.categoryBudgets,
      recurringBills:
        safeCloud.recurringBills !== undefined
          ? sanitizeBills(safeCloud.recurringBills)
          : local.recurringBills,
      receivables:
        safeCloud.receivables !== undefined
          ? sanitizeReceivables(safeCloud.receivables)
          : local.receivables,
      savingsMeta: mergedSavingsMeta,
    };

    writeLocalPrefs(merged);
    setPrefs(merged);
    emitDataChanged();
  }, [user]);

  async function commitPrefs(updater: (current: KasflowPrefs) => KasflowPrefs): Promise<string | null> {
    const next = updater(readLocalPrefs());
    writeLocalPrefs(next);
    setPrefs(next);
    if (user) {
      lastHydratedSignature = `${user.id}:${JSON.stringify({ prefs: next, savingsMeta: next.savingsMeta })}`;
    }
    emitDataChanged();

    if (!user || !isSupabaseConfigured) return null;

    setSyncingPrefs(true);
    const { error } = await supabase.auth.updateUser({
      data: {
        kasflow_prefs: next,
        savings_meta: next.savingsMeta,
      },
    });
    setSyncingPrefs(false);
    return error ? error.message : null;
  }

  function saveDisplayName(nextName: string): Promise<string | null> {
    const trimmed = nextName.trim();
    return commitPrefs((curr) => ({ ...curr, displayName: trimmed }));
  }

  function saveMonthlyBudget(amount: number): Promise<string | null> {
    const safe = Number.isFinite(amount) && amount > 0 ? Math.trunc(amount) : 0;
    return commitPrefs((curr) => ({ ...curr, monthlyBudget: safe }));
  }

  function saveCategoryBudget(categoryId: string, amount: number): Promise<string | null> {
    const safe = Number.isFinite(amount) && amount > 0 ? Math.trunc(amount) : 0;
    return commitPrefs((curr) => {
      const nextBudgets = { ...curr.categoryBudgets };
      if (safe > 0) nextBudgets[categoryId] = safe;
      else delete nextBudgets[categoryId];
      return { ...curr, categoryBudgets: nextBudgets };
    });
  }

  function addRecurringBill(input: Omit<RecurringBill, 'id'>): Promise<string | null> {
    const bill: RecurringBill = {
      id: generateId(),
      name: input.name.trim(),
      amount: Math.max(1, Math.trunc(input.amount)),
      dueDay: Math.min(31, Math.max(1, Math.trunc(input.dueDay))),
      accountId: input.accountId,
      categoryId: input.categoryId,
    };
    return commitPrefs((curr) => ({
      ...curr,
      recurringBills: [...curr.recurringBills, bill],
    }));
  }

  function deleteRecurringBill(id: string): Promise<string | null> {
    return commitPrefs((curr) => ({
      ...curr,
      recurringBills: curr.recurringBills.filter((b) => b.id !== id),
    }));
  }

  function addReceivable(input: {
    personName: string;
    amount: number;
    note?: string;
  }): Promise<string | null> {
    const item: ReceivableItem = {
      id: generateId(),
      personName: input.personName.trim(),
      amount: Math.max(1, Math.trunc(input.amount)),
      note: input.note?.trim() ?? '',
      createdAt: new Date().toISOString(),
      settled: false,
    };
    return commitPrefs((curr) => ({
      ...curr,
      receivables: [item, ...curr.receivables],
    }));
  }

  function settleReceivable(id: string): Promise<string | null> {
    return commitPrefs((curr) => ({
      ...curr,
      receivables: curr.receivables.map((r) => (r.id === id ? { ...r, settled: true } : r)),
    }));
  }

  function deleteReceivable(id: string): Promise<string | null> {
    return commitPrefs((curr) => ({
      ...curr,
      receivables: curr.receivables.filter((r) => r.id !== id),
    }));
  }

  function saveSavingsMeta(accountId: string, meta: SavingsPurposeMeta | null): Promise<string | null> {
    return commitPrefs((curr) => {
      const nextMeta = { ...curr.savingsMeta };
      if (!meta || !meta.purposeLabel.trim()) {
        delete nextMeta[accountId];
      } else {
        nextMeta[accountId] = {
          purposeLabel: meta.purposeLabel.trim(),
          icon: meta.icon.trim() || 'piggy-bank',
          targetDate: meta.targetDate?.trim() || null,
          note: meta.note?.trim() || undefined,
        };
      }
      return { ...curr, savingsMeta: nextMeta };
    });
  }

  return {
    savedDisplayName: prefs.displayName,
    monthlyBudget: prefs.monthlyBudget,
    categoryBudgets: prefs.categoryBudgets,
    recurringBills: prefs.recurringBills,
    receivables: prefs.receivables,
    savingsMeta: prefs.savingsMeta,
    syncingPrefs,
    saveDisplayName,
    saveMonthlyBudget,
    saveCategoryBudget,
    addRecurringBill,
    deleteRecurringBill,
    addReceivable,
    settleReceivable,
    deleteReceivable,
    saveSavingsMeta,
  };
}
