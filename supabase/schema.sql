-- ============================================================
-- Event Attendance Dashboard — Supabase Schema & Realtime Setup
-- Paste into Supabase Dashboard -> SQL Editor -> Run
-- ============================================================

-- 1. Create attendees table
create table if not exists public.attendees (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text default '',
  category text not null default 'General',
  email text default '',
  phone text default '',
  ticket_code text default '', -- Used as Student ID
  seat text default '',
  notes text default '',
  checked_in boolean not null default false,
  checked_in_at timestamptz,
  checked_in_by text default '',
  is_walk_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Indexes for fast search and filtering
create index if not exists idx_attendees_checked_in on public.attendees (checked_in);
create index if not exists idx_attendees_category on public.attendees (category);
create index if not exists idx_attendees_ticket_code on public.attendees (ticket_code);
create index if not exists idx_attendees_name on public.attendees (name);

-- 3. Auto-update updated_at timestamp
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_attendees_updated_at on public.attendees;
create trigger trg_attendees_updated_at
  before update on public.attendees
  for each row
  execute function public.set_updated_at();

-- 4. Grant table access to Supabase API roles
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.attendees to anon, authenticated;

-- 5. Row Level Security (RLS)
-- By default allows authenticated staff accounts (and anon if not locked down yet).
-- To strictly require login at the database level too, remove "anon," below.
alter table public.attendees enable row level security;

drop policy if exists "Allow anon read attendees" on public.attendees;
create policy "Allow anon read attendees"
  on public.attendees for select
  to anon, authenticated
  using (true);

drop policy if exists "Allow anon insert attendees" on public.attendees;
create policy "Allow anon insert attendees"
  on public.attendees for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Allow anon update attendees" on public.attendees;
create policy "Allow anon update attendees"
  on public.attendees for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon delete attendees" on public.attendees;
create policy "Allow anon delete attendees"
  on public.attendees for delete
  to anon, authenticated
  using (true);

-- 6. Enable Supabase Realtime for multi-staff live sync
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'attendees'
  ) then
    alter publication supabase_realtime add table public.attendees;
  end if;
end $$;
