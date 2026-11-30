import { useCallback, useEffect, useMemo, useState } from 'react';
import { DATA_CHANGED_EVENT, emitDataChanged, isSupabaseConfigured, supabase } from '../lib/supabase';
import type { Database, Transaction } from '../types/database';
import { useAuth } from './useAuth';

export type RecordTransactionParams = Database['public']['Functions']['record_transaction']['Args'];

function normalizeTransaction(row: Transaction): Transaction {
  return {
    ...row,
    amount: Number(row.amount) || 0,
  };
}

export function useTransactions() {
  const { user } = useAuth();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchTransactions = useCallback(async () => {
    if (!user || !isSupabaseConfigured) {
      setTransactions([]);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    const PAGE_SIZE = 1000;
    const allRows: Transaction[] = [];
    let from = 0;

    while (true) {
      const { data, error: queryError } = await supabase
        .from('transactions')
        .select('*')
        .eq('user_id', user.id)
        .order('transaction_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + PAGE_SIZE - 1);

      if (queryError) {
        setError('Gagal memuat riwayat transaksi dari Supabase.');
        setTransactions([]);
        setLoading(false);
        return;
      }

      const batch = data ?? [];
      for (const row of batch) {
        allRows.push(normalizeTransaction(row));
      }
      if (batch.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    setTransactions(allRows);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void fetchTransactions();
  }, [fetchTransactions]);

  useEffect(() => {
    const onChanged = () => {
      void fetchTransactions();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, onChanged);
  }, [fetchTransactions]);

  const { monthlyIncome, monthlyExpense, monthlyOperationalExpense } = useMemo(() => {
    const now = new Date();
    const startMs = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0).getTime();
    const endMs = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();

    let income = 0;
    let expense = 0;
    let opExpense = 0;

    for (const tx of transactions) {
      const txMs = new Date(tx.transaction_date).getTime();
      if (txMs < startMs || txMs > endMs) continue;
      if (tx.type === 'income') {
        income += tx.amount;
      } else if (tx.type === 'expense') {
        expense += tx.amount;
        if (tx.is_operational) {
          opExpense += tx.amount;
        }
      }
    }

    return {
      monthlyIncome: income,
      monthlyExpense: expense,
      monthlyOperationalExpense: opExpense,
    };
  }, [transactions]);

  async function recordTransaction(params: RecordTransactionParams): Promise<string | null> {
    const { error: rpcError } = await supabase.rpc('record_transaction', params);
    if (rpcError) return rpcError.message;
    emitDataChanged();
    return null;
  }

  async function deleteTransaction(transactionId: string): Promise<string | null> {
    const { error: rpcError } = await supabase.rpc('delete_transaction_and_revert', {
      p_transaction_id: transactionId,
    });
    if (rpcError) return rpcError.message;
    emitDataChanged();
    return null;
  }

  return {
    transactions,
    monthlyIncome,
    monthlyExpense,
    monthlyOperationalExpense,
    loading,
    error,
    refetch: fetchTransactions,
    recordTransaction,
    deleteTransaction,
  };
}
