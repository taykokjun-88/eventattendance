-- ============================================================
-- Event Attendance Dashboard — Supabase Schema & Realtime Setup
-- 在 Supabase Dashboard -> SQL Editor 中粘贴并点击 Run 执行
-- ============================================================

-- 1. 创建参会者表
create table if not exists public.attendees (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company text default '',
  category text not null default 'General',
  email text default '',
  phone text default '',
  ticket_code text default '',
  seat text default '',
  notes text default '',
  checked_in boolean not null default false,
  checked_in_at timestamptz,
  checked_in_by text default '',
  is_walk_in boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. 常用查询索引（加快大名单筛选与排序）
create index if not exists idx_attendees_checked_in on public.attendees (checked_in);
create index if not exists idx_attendees_category on public.attendees (category);
create index if not exists idx_attendees_name on public.attendees (name);

-- 3. 自动更新 updated_at 触发器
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

-- 4. 启用行级安全策略 (RLS) — 允许持有 Anon Key 的前台工作人员读写
-- 提示：若需要登录认证限制，可改为 auth.role() = 'authenticated'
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

-- 5. 开启 Supabase Realtime 实时推送（多人同时点名核心配置）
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
