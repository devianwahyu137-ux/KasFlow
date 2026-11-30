import { useCallback, useEffect, useMemo, useState } from 'react';
import { DATA_CHANGED_EVENT, emitDataChanged, isSupabaseConfigured, supabase } from '../lib/supabase';
import type { Account, AccountType, PocketType } from '../types/database';
import { useAuth } from './useAuth';

export interface MainAccountSummary extends Account {
  freeBalance: number;
  allocatedBalance: number;
  physicalBalance: number;
}

const ACCOUNT_ICON_BY_TYPE: Record<AccountType, string> = {
  bank: 'landmark',
  ewallet: 'smartphone',
  cash: 'banknote',
};

function normalizeAccount(row: Account): Account {
  return {
    ...row,
    balance: Number(row.balance) || 0,
    target_amount: row.target_amount !== null ? Number(row.target_amount) : null,
  };
}

export function useAccounts() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchAccounts = useCallback(async () => {
    if (!user || !isSupabaseConfigured) {
      setAccounts([]);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    const { data, error: queryError } = await supabase
      .from('accounts')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: true });

    if (queryError) {
      setError('Gagal memuat data rekening dari Supabase.');
      setAccounts([]);
    } else {
      setAccounts((data ?? []).map(normalizeAccount));
    }

    setLoading(false);
  }, [user]);

  useEffect(() => {
    void fetchAccounts();
  }, [fetchAccounts]);

  useEffect(() => {
    const onChanged = () => {
      void fetchAccounts();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, onChanged);
  }, [fetchAccounts]);

  const {
    activeAccounts,
    mainAccounts,
    pockets,
    archivedPockets,
    pocketsByParent,
    accountMap,
    totalFreeBalance,
    totalAllocatedBalance,
    totalPhysicalBalance,
  } = useMemo(() => {
    // Keep archived accounts in accountMap so historical transaction labels resolve cleanly.
    const map: Record<string, Account> = {};
    for (const acc of accounts) {
      map[acc.id] = acc;
    }

    const active = accounts.filter((a) => !a.is_archived);
    const pocketRows = active.filter((a) => a.parent_account_id !== null);
    const archivedPocketRows = accounts.filter(
      (a) => a.is_archived && a.parent_account_id !== null,
    );
    const allocatedMap = new Map<string, number>();
    const groupedPockets: Record<string, Account[]> = {};

    for (const pocket of pocketRows) {
      if (!pocket.parent_account_id) continue;
      allocatedMap.set(
        pocket.parent_account_id,
        (allocatedMap.get(pocket.parent_account_id) ?? 0) + pocket.balance,
      );
      if (!groupedPockets[pocket.parent_account_id]) {
        groupedPockets[pocket.parent_account_id] = [];
      }
      groupedPockets[pocket.parent_account_id].push(pocket);
    }

    const mainRows: MainAccountSummary[] = active
      .filter((a) => a.parent_account_id === null)
      .map((acc) => {
        const freeBalance = acc.balance;
        const allocatedBalance = allocatedMap.get(acc.id) ?? 0;
        return {
          ...acc,
          freeBalance,
          allocatedBalance,
          physicalBalance: freeBalance + allocatedBalance,
        };
      });

    const freeSum = mainRows.reduce((sum, a) => sum + a.freeBalance, 0);
    const allocSum = mainRows.reduce((sum, a) => sum + a.allocatedBalance, 0);

    return {
      activeAccounts: active,
      mainAccounts: mainRows,
      pockets: pocketRows,
      archivedPockets: archivedPocketRows,
      pocketsByParent: groupedPockets,
      accountMap: map,
      totalFreeBalance: freeSum,
      totalAllocatedBalance: allocSum,
      totalPhysicalBalance: freeSum + allocSum,
    };
  }, [accounts]);

  async function createAccount(input: {
    name: string;
    type: AccountType;
    initialBalance: number;
    color: string;
  }): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';

    const { error: insertError } = await supabase.from('accounts').insert({
      user_id: user.id,
      name: input.name.trim(),
      type: input.type,
      parent_account_id: null,
      pocket_type: 'main',
      balance: input.initialBalance,
      color: input.color,
      icon: ACCOUNT_ICON_BY_TYPE[input.type],
    });

    if (insertError) return insertError.message;

    emitDataChanged();
    return null;
  }

  async function updateAccount(
    id: string,
    input: { name: string; type: AccountType; color: string },
  ): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';

    const { error: updateError } = await supabase
      .from('accounts')
      .update({
        name: input.name.trim(),
        type: input.type,
        color: input.color,
        icon: ACCOUNT_ICON_BY_TYPE[input.type],
      })
      .eq('id', id)
      .eq('user_id', user.id);

    if (updateError) return updateError.message;

    emitDataChanged();
    return null;
  }

  async function createPocket(input: {
    parentAccountId: string;
    name: string;
    pocketType: Exclude<PocketType, 'main'>;
    targetAmount: number | null;
    color: string;
    icon?: string;
    initialAllocation?: number;
  }): Promise<{ error: string | null; accountId?: string }> {
    if (!user) return { error: 'Sesi pengguna tidak ditemukan.' };
    const parent = accountMap[input.parentAccountId];
    if (!parent) return { error: 'Rekening induk tidak ditemukan.' };

    const { data: created, error: insertError } = await supabase
      .from('accounts')
      .insert({
        user_id: user.id,
        name: input.name.trim(),
        type: parent.type,
        parent_account_id: input.parentAccountId,
        pocket_type: input.pocketType,
        target_amount: input.targetAmount,
        balance: 0,
        color: input.color,
        icon: input.icon?.trim() || 'piggy-bank',
      })
      .select('id')
      .single();

    if (insertError || !created?.id) {
      return { error: insertError?.message ?? 'Gagal membuat tabungan baru.' };
    }

    const initAlloc = Math.round(Number(input.initialAllocation) || 0);
    if (initAlloc > 0) {
      const { error: txErr } = await supabase.rpc('record_transaction', {
        p_type: 'transfer',
        p_amount: initAlloc,
        p_account_id: input.parentAccountId,
        p_to_account_id: created.id,
        p_category_id: null,
        p_is_operational: false,
        p_note: `Alokasi Awal ${input.name.trim()}`,
        p_transaction_date: new Date().toISOString(),
        p_admin_fee: 0,
        p_pass_through_expense: false,
      });

      if (txErr) {
        await supabase.from('accounts').delete().eq('id', created.id).eq('user_id', user.id);
        return { error: txErr.message };
      }
    }

    emitDataChanged();
    return { error: null, accountId: created.id };
  }

  async function updatePocket(
    id: string,
    input: {
      parentAccountId: string;
      name: string;
      pocketType: Exclude<PocketType, 'main'>;
      targetAmount: number | null;
      color: string;
      icon?: string;
    },
  ): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';
    const parent = accountMap[input.parentAccountId];
    if (!parent) return 'Rekening induk tidak ditemukan.';

    const { error: updateError } = await supabase
      .from('accounts')
      .update({
        parent_account_id: input.parentAccountId,
        type: parent.type,
        name: input.name.trim(),
        pocket_type: input.pocketType,
        target_amount: input.targetAmount,
        color: input.color,
        ...(input.icon?.trim() ? { icon: input.icon.trim() } : {}),
      })
      .eq('id', id)
      .eq('user_id', user.id);

    if (updateError) return updateError.message;

    emitDataChanged();
    return null;
  }

  async function reconcileAccount(
    accountId: string,
    actualBalance: number,
    note?: string,
  ): Promise<string | null> {
    const { error: rpcError } = await supabase.rpc('reconcile_account_balance', {
      p_account_id: accountId,
      p_actual_balance: actualBalance,
      p_note: note?.trim() || 'Penyesuaian Saldo',
    });

    if (rpcError) return rpcError.message;

    emitDataChanged();
    return null;
  }

  async function resetRoutinePocket(pocketId: string, returnToParent = true): Promise<string | null> {
    const { error: rpcError } = await supabase.rpc('reset_routine_pocket', {
      p_pocket_id: pocketId,
      p_return_to_parent: returnToParent,
    });

    if (rpcError) return rpcError.message;

    emitDataChanged();
    return null;
  }

  async function archivePocket(pocketId: string): Promise<string | null> {
    const { error: rpcError } = await supabase.rpc('archive_pocket', {
      p_pocket_id: pocketId,
    });

    if (rpcError) return rpcError.message;

    emitDataChanged();
    return null;
  }

  return {
    accounts: activeAccounts,
    mainAccounts,
    pockets,
    archivedPockets,
    pocketsByParent,
    accountMap,
    totalFreeBalance,
    totalAllocatedBalance,
    totalPhysicalBalance,
    loading,
    error,
    refetch: fetchAccounts,
    createAccount,
    updateAccount,
    createPocket,
    updatePocket,
    reconcileAccount,
    resetRoutinePocket,
    archivePocket,
  };
}
