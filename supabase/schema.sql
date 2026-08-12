-- ============================================================
-- Check-in page — Supabase schema
-- Run this once in your Supabase project: SQL Editor -> New query -> Run.
-- Safe to re-run (idempotent).
-- ============================================================

-- gen_random_uuid() is core Postgres since v13, so no extension is needed.

-- ---------- Tables ----------

create table if not exists public.members (
  id         uuid primary key default gen_random_uuid(),
  phone      text not null unique,          -- normalized: digits only
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.check_ins (
  id            uuid primary key default gen_random_uuid(),
  member_id     uuid not null references public.members(id) on delete cascade,
  checked_in_at timestamptz not null default now()
);

create index if not exists check_ins_at_idx     on public.check_ins (checked_in_at desc);
create index if not exists check_ins_member_idx on public.check_ins (member_id);

-- ---------- Row Level Security ----------
-- RLS is on and NO policies are created, so the public `anon` key cannot read
-- or write these tables directly. Every operation goes through the two
-- SECURITY DEFINER functions below, which are the only surface exposed to the
-- browser. This means a leaked anon key cannot dump your member list.

alter table public.members   enable row level security;
alter table public.check_ins enable row level security;

revoke all on public.members   from anon, authenticated;
revoke all on public.check_ins from anon, authenticated;

-- ---------- Helpers ----------

-- Digits only, so "(555) 123-4567", "555-123-4567" and "+1 555 123 4567" all
-- resolve to the same member. A leading US/Canada country code is dropped;
-- without that, the same person typing "+1" first would get a second record.
create or replace function public.normalize_phone(p text)
returns text
language sql
immutable
as $$
  with d as (
    select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as v
  )
  select case
           when length(v) = 11 and left(v, 1) = '1' then substr(v, 2)
           else v
         end
  from d
$$;

-- ---------- check_in(phone, name) ----------
-- Returns one of:
--   {"status":"invalid_phone"}
--   {"status":"not_found", "phone":"..."}                  -> ask the UI for a name
--   {"status":"checked_in","name":..,"phone":..,"today_count":N}
--   {"status":"created",   "name":..,"phone":..,"today_count":N}

create or replace function public.check_in(p_phone text, p_name text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone   text;
  v_name    text;
  v_member  public.members%rowtype;
  v_created boolean := false;
  v_count   integer;
begin
  v_phone := public.normalize_phone(p_phone);

  if length(v_phone) < 7 then
    return jsonb_build_object('status', 'invalid_phone');
  end if;

  select * into v_member from public.members where phone = v_phone;

  if not found then
    v_name := nullif(btrim(coalesce(p_name, '')), '');

    -- No name supplied: tell the UI to prompt for one (the bonus flow).
    if v_name is null then
      return jsonb_build_object('status', 'not_found', 'phone', v_phone);
    end if;

    -- on conflict guards against two kiosks registering the same number at
    -- once; the no-op update lets us RETURNING the existing row either way.
    insert into public.members (phone, name)
    values (v_phone, v_name)
    on conflict (phone) do update set name = public.members.name
    returning * into v_member;

    v_created := true;
  end if;

  insert into public.check_ins (member_id) values (v_member.id);

  select count(*) into v_count
    from public.check_ins
   where checked_in_at >= date_trunc('day', now());

  return jsonb_build_object(
    'status',      case when v_created then 'created' else 'checked_in' end,
    'name',        v_member.name,
    'phone',       v_member.phone,
    'today_count', v_count
  );
end;
$$;

-- ---------- checkin_stats() ----------
-- Today's running count + the last few check-ins, for the board on load.

create or replace function public.checkin_stats()
returns jsonb
language sql
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'today_count', (
      select count(*) from public.check_ins
       where checked_in_at >= date_trunc('day', now())
    ),
    'recent', coalesce((
      select jsonb_agg(
               jsonb_build_object('name', m.name, 'at', c.checked_in_at)
               order by c.checked_in_at desc
             )
        from (
          select * from public.check_ins order by checked_in_at desc limit 5
        ) c
        join public.members m on m.id = c.member_id
    ), '[]'::jsonb)
  )
$$;

-- ---------- Grants ----------
-- Functions are EXECUTE-to-PUBLIC by default; be explicit instead.

revoke execute on function public.check_in(text, text) from public;
revoke execute on function public.checkin_stats()      from public;

grant execute on function public.check_in(text, text) to anon, authenticated;
grant execute on function public.checkin_stats()      to anon, authenticated;
