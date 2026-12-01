-- ============================================================
-- Event Attendance Dashboard — Multi-Event Supabase Schema
-- Safe to run on both fresh and existing databases!
-- Paste into Supabase Dashboard -> SQL Editor -> Run
-- ============================================================

-- 1. Create events table
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  event_date text default '',
  created_at timestamptz not null default now()
);

-- 2. Create attendees table (if fresh)
create table if not exists public.attendees (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events(id) on delete cascade,
  name text not null,
  company text default '',       -- FICO (Faculty / Department)
  category text not null default 'Student', -- Role: Student / UBD Staff / Public
  email text default '',
  phone text default '',
  ticket_code text default '',   -- Student ID (only for Student)
  seat text default '',
  notes text default '',
  checked_in boolean not null default false,
  checked_in_at timestamptz,
  checked_in_by text default '',
  is_walk_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Safely add event_id column if upgrading from earlier schema
alter table public.attendees
  add column if not exists event_id uuid references public.events(id) on delete cascade;

-- 4. Indexes for fast lookup
create index if not exists idx_attendees_event_id on public.attendees (event_id);
create index if not exists idx_attendees_checked_in on public.attendees (checked_in);
create index if not exists idx_attendees_category on public.attendees (category);
create index if not exists idx_attendees_ticket_code on public.attendees (ticket_code);
create index if not exists idx_attendees_name on public.attendees (name);

-- 5. Auto-update updated_at timestamp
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

-- 6. Grant table access to Supabase API roles
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.events to anon, authenticated;
grant select, insert, update, delete on table public.attendees to anon, authenticated;

-- 7. Row Level Security (RLS)
alter table public.events enable row level security;
alter table public.attendees enable row level security;

drop policy if exists "Allow staff all events" on public.events;
create policy "Allow staff all events"
  on public.events for all
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Allow anon read attendees" on public.attendees;
drop policy if exists "Allow anon insert attendees" on public.attendees;
drop policy if exists "Allow anon update attendees" on public.attendees;
drop policy if exists "Allow anon delete attendees" on public.attendees;
drop policy if exists "Allow staff all attendees" on public.attendees;
create policy "Allow staff all attendees"
  on public.attendees for all
  to anon, authenticated
  using (true)
  with check (true);

-- 8. Enable Supabase Realtime for both tables
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'events'
  ) then
    alter publication supabase_realtime add table public.events;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'attendees'
  ) then
    alter publication supabase_realtime add table public.attendees;
  end if;
end $$;
