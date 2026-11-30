import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DATA_CHANGED_EVENT,
  emitDataChanged,
  findMissingDefaultCategories,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import type { Category, CategoryType } from '../types/database';
import { useAuth } from './useAuth';

const syncedUsersThisSession = new Set<string>();

export function useCategories() {
  const { user } = useAuth();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCategories = useCallback(async () => {
    if (!user || !isSupabaseConfigured) {
      setCategories([]);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    const { data, error: queryError } = await supabase
      .from('categories')
      .select('*')
      .eq('user_id', user.id)
      .order('type', { ascending: false })
      .order('created_at', { ascending: true });

    if (queryError) {
      setError('Gagal memuat kategori dari Supabase. Pastikan migrasi SQL sudah dijalankan.');
      setCategories([]);
    } else {
      let rows = data ?? [];

      // Idempotently seed any newly added lifestyle/investment default categories once per session.
      if (!syncedUsersThisSession.has(user.id)) {
        syncedUsersThisSession.add(user.id);
        const missing = findMissingDefaultCategories(rows);
        if (missing.length > 0) {
          const { data: inserted } = await supabase
            .from('categories')
            .insert(
              missing.map((m) => ({
                user_id: user.id,
                name: m.name,
                type: m.type,
                icon: m.icon,
              })),
            )
            .select('*');
          if (inserted && inserted.length > 0) {
            rows = [...rows, ...inserted];
          }
        }
      }

      setCategories(rows);
    }

    setLoading(false);
  }, [user]);

  useEffect(() => {
    void fetchCategories();
  }, [fetchCategories]);

  useEffect(() => {
    const onChanged = () => {
      void fetchCategories();
    };
    window.addEventListener(DATA_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, onChanged);
  }, [fetchCategories]);

  const incomeCategories = useMemo(
    () => categories.filter((c) => c.type === 'income'),
    [categories],
  );
  const expenseCategories = useMemo(
    () => categories.filter((c) => c.type === 'expense'),
    [categories],
  );

  async function createCategory(input: {
    name: string;
    type: CategoryType;
    icon: string;
  }): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';
    const trimmed = input.name.trim();
    if (!trimmed) return 'Nama kategori wajib diisi.';
    if (
      categories.some(
        (c) => c.type === input.type && c.name.trim().toLowerCase() === trimmed.toLowerCase(),
      )
    ) {
      return 'Kategori dengan nama tersebut sudah tersedia.';
    }

    const { error: insertError } = await supabase.from('categories').insert({
      user_id: user.id,
      name: trimmed,
      type: input.type,
      icon: input.icon || 'tag',
    });

    if (insertError) return insertError.message;

    emitDataChanged();
    return null;
  }

  async function deleteCategory(id: string): Promise<string | null> {
    if (!user) return 'Sesi pengguna tidak ditemukan.';

    const { error: deleteError } = await supabase
      .from('categories')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    if (deleteError) return deleteError.message;

    emitDataChanged();
    return null;
  }

  return {
    categories,
    incomeCategories,
    expenseCategories,
    loading,
    error,
    refetch: fetchCategories,
    createCategory,
    deleteCategory,
  };
}
