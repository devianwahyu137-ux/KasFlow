import { useCallback, useEffect, useState } from 'react';
import { DATA_CHANGED_EVENT, emitDataChanged, isSupabaseConfigured, supabase } from '../lib/supabase';
import type { TransactionPreset, TransactionType } from '../types/database';
import { useAuth } from './useAuth';

function normalizePreset(row: TransactionPreset): TransactionPreset {
  return {
    ...row,
    amount: Number(row.amount) || 0,
  };
}

export function usePresets() {
  const { user } = useAuth();
  const [presets, setPresets] = useState<TransactionPreset[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPresets = useCallback(async () => {
    if (!user || !isSupabaseConfigured) {
      setPresets([]);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    const { data, error: queryError } = await supabase
      .from('transaction_presets')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: true });

    if (queryError) {
      setError('Gagal memuat template transaksi.');
      setPresets([]);
    } else {
      setPresets((data ?? []).map(normalizePreset));
    }

    setLoading(false);
  }, [user]);

  useEffect(() => {
    void fetchPresets();
  }, [fetchPresets]);

  useEffect(() => {
    const onChanged = () => {
      void fetchPresets();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, onChanged);
  }, [fetchPresets]);

  async function createPreset(input: {
    title: string;
    type: TransactionType;
    amount: number;
    accountId: string;
    toAccountId?: string | null;
    categoryId?: string | null;
    isOperational: boolean;
    note?: string | null;
  }): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';

    const { error: insertError } = await supabase.from('transaction_presets').insert({
      user_id: user.id,
      title: input.title.trim(),
      type: input.type,
      amount: input.amount,
      account_id: input.accountId,
      to_account_id: input.type === 'transfer' ? (input.toAccountId ?? null) : null,
      category_id: input.categoryId ?? null,
      is_operational: input.isOperational,
      note: input.note?.trim() || null,
    });

    if (insertError) {
      return insertError.message;
    }

    emitDataChanged();
    return null;
  }

  async function deletePreset(id: string): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';

    const { error: deleteError } = await supabase
      .from('transaction_presets')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (deleteError) {
      return deleteError.message;
    }

    emitDataChanged();
    return null;
  }

  return {
    presets,
    loading,
    error,
    refetch: fetchPresets,
    createPreset,
    deletePreset,
  };
}
