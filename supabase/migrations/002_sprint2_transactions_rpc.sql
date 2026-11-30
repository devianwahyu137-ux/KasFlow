-- 002_sprint2_transactions_rpc.sql
-- Idempotent atomic PostgreSQL RPC functions (SECURITY INVOKER) for recording transactions,
-- deleting & reverting transactions, and reconciling account balances while respecting RLS.

create or replace function public.record_transaction(
  p_type text,
  p_amount numeric,
  p_account_id uuid,
  p_to_account_id uuid default null,
  p_category_id uuid default null,
  p_is_operational boolean default true,
  p_note text default null,
  p_transaction_date timestamptz default now(),
  p_admin_fee numeric default 0,
  p_pass_through_expense boolean default false
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_tx_date timestamptz := coalesce(p_transaction_date, now());
  v_is_op boolean := coalesce(p_is_operational, true);
  v_fee numeric := coalesce(p_admin_fee, 0);
  v_pass_through boolean := coalesce(p_pass_through_expense, false);
  v_note text := nullif(trim(p_note), '');
  v_tx_id uuid;
  v_admin_category_id uuid;
  v_locked_count int;
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  if p_type not in ('income', 'expense', 'transfer') then
    raise exception 'Tipe transaksi tidak valid: %', p_type;
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal transaksi harus lebih dari 0';
  end if;

  if v_fee < 0 then
    raise exception 'Biaya admin tidak boleh negatif';
  end if;

  if p_category_id is not null and not exists (
    select 1 from public.categories where id = p_category_id and user_id = v_user_id
  ) then
    raise exception 'Kategori tidak ditemukan';
  end if;

  if p_type = 'transfer' then
    if p_to_account_id is null or p_to_account_id = p_account_id then
      raise exception 'Rekening tujuan transfer harus berbeda dari rekening asal';
    end if;

    -- Lock both accounts in deterministic UUID order to prevent deadlocks.
    select count(*) into v_locked_count
    from (
      select id
      from public.accounts
      where id in (p_account_id, p_to_account_id)
        and user_id = v_user_id
        and is_archived = false
      order by id
      for update
    ) locked;

    if v_locked_count <> 2 then
      raise exception 'Rekening asal atau tujuan tidak valid';
    end if;

    insert into public.transactions (
      user_id,
      type,
      amount,
      account_id,
      to_account_id,
      category_id,
      is_operational,
      note,
      source,
      transaction_date
    ) values (
      v_user_id,
      'transfer',
      p_amount,
      p_account_id,
      p_to_account_id,
      null,
      v_is_op,
      v_note,
      'web',
      v_tx_date
    )
    returning id into v_tx_id;

    update public.accounts
    set balance = balance - p_amount
    where id = p_account_id and user_id = v_user_id;

    update public.accounts
    set balance = balance + p_amount
    where id = p_to_account_id and user_id = v_user_id;

    if v_fee > 0 then
      select id into v_admin_category_id
      from public.categories
      where user_id = v_user_id
        and type = 'expense'
        and name = 'Biaya Admin Bank'
      order by created_at asc
      limit 1;

      insert into public.transactions (
        user_id,
        type,
        amount,
        account_id,
        to_account_id,
        category_id,
        is_operational,
        note,
        source,
        transaction_date
      ) values (
        v_user_id,
        'expense',
        v_fee,
        p_account_id,
        null,
        v_admin_category_id,
        true,
        'Biaya Admin Transfer',
        'web',
        v_tx_date
      );

      update public.accounts
      set balance = balance - v_fee
      where id = p_account_id and user_id = v_user_id;
    end if;

    if v_pass_through then
      insert into public.transactions (
        user_id,
        type,
        amount,
        account_id,
        to_account_id,
        category_id,
        is_operational,
        note,
        source,
        transaction_date
      ) values (
        v_user_id,
        'expense',
        p_amount,
        p_to_account_id,
        null,
        p_category_id,
        v_is_op,
        v_note,
        'web',
        v_tx_date
      );

      update public.accounts
      set balance = balance - p_amount
      where id = p_to_account_id and user_id = v_user_id;
    end if;

    return v_tx_id;
  end if;

  -- Income or Expense path
  perform id
  from public.accounts
  where id = p_account_id
    and user_id = v_user_id
    and is_archived = false
  for update;

  if not found then
    raise exception 'Rekening tidak ditemukan';
  end if;

  insert into public.transactions (
    user_id,
    type,
    amount,
    account_id,
    to_account_id,
    category_id,
    is_operational,
    note,
    source,
    transaction_date
  ) values (
    v_user_id,
    p_type,
    p_amount,
    p_account_id,
    null,
    p_category_id,
    v_is_op,
    v_note,
    'web',
    v_tx_date
  )
  returning id into v_tx_id;

  if p_type = 'income' then
    update public.accounts
    set balance = balance + p_amount
    where id = p_account_id and user_id = v_user_id;
  else
    update public.accounts
    set balance = balance - p_amount
    where id = p_account_id and user_id = v_user_id;
  end if;

  return v_tx_id;
end;
$$;

create or replace function public.delete_transaction_and_revert(
  p_transaction_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_tx public.transactions%rowtype;
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  select * into v_tx
  from public.transactions
  where id = p_transaction_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Transaksi tidak ditemukan';
  end if;

  if v_tx.type = 'income' then
    perform id from public.accounts where id = v_tx.account_id and user_id = v_user_id for update;
    update public.accounts
    set balance = balance - v_tx.amount
    where id = v_tx.account_id and user_id = v_user_id;
  elsif v_tx.type = 'expense' then
    perform id from public.accounts where id = v_tx.account_id and user_id = v_user_id for update;
    update public.accounts
    set balance = balance + v_tx.amount
    where id = v_tx.account_id and user_id = v_user_id;
  elsif v_tx.type = 'transfer' then
    -- Lock both accounts in deterministic UUID order before reverting balances.
    perform id
    from public.accounts
    where id in (v_tx.account_id, v_tx.to_account_id)
      and user_id = v_user_id
    order by id
    for update;

    update public.accounts
    set balance = balance + v_tx.amount
    where id = v_tx.account_id and user_id = v_user_id;

    if v_tx.to_account_id is not null then
      update public.accounts
      set balance = balance - v_tx.amount
      where id = v_tx.to_account_id and user_id = v_user_id;
    end if;
  end if;

  delete from public.transactions
  where id = p_transaction_id and user_id = v_user_id;
end;
$$;

create or replace function public.reconcile_account_balance(
  p_account_id uuid,
  p_actual_balance numeric,
  p_note text default 'Penyesuaian Saldo'
)
returns numeric
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_current_balance numeric;
  v_diff numeric;
  v_note text := coalesce(nullif(trim(p_note), ''), 'Penyesuaian Saldo');
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  if p_actual_balance is null then
    raise exception 'Saldo aktual wajib diisi';
  end if;

  select balance into v_current_balance
  from public.accounts
  where id = p_account_id
    and user_id = v_user_id
    and is_archived = false
  for update;

  if not found then
    raise exception 'Rekening tidak ditemukan';
  end if;

  v_diff := p_actual_balance - v_current_balance;

  if v_diff = 0 then
    return 0;
  end if;

  if v_diff > 0 then
    insert into public.transactions (
      user_id,
      type,
      amount,
      account_id,
      is_operational,
      note,
      source,
      transaction_date
    ) values (
      v_user_id,
      'income',
      v_diff,
      p_account_id,
      false,
      v_note,
      'web',
      now()
    );
  else
    insert into public.transactions (
      user_id,
      type,
      amount,
      account_id,
      is_operational,
      note,
      source,
      transaction_date
    ) values (
      v_user_id,
      'expense',
      abs(v_diff),
      p_account_id,
      false,
      v_note,
      'web',
      now()
    );
  end if;

  update public.accounts
  set balance = p_actual_balance
  where id = p_account_id and user_id = v_user_id;

  return v_diff;
end;
$$;

revoke all on function public.record_transaction(text, numeric, uuid, uuid, uuid, boolean, text, timestamptz, numeric, boolean) from public, anon;
grant execute on function public.record_transaction(text, numeric, uuid, uuid, uuid, boolean, text, timestamptz, numeric, boolean) to authenticated;

revoke all on function public.delete_transaction_and_revert(uuid) from public, anon;
grant execute on function public.delete_transaction_and_revert(uuid) to authenticated;

revoke all on function public.reconcile_account_balance(uuid, numeric, text) from public, anon;
grant execute on function public.reconcile_account_balance(uuid, numeric, text) to authenticated;
