-- Claude Switcher — anonymous install / activation stats.
-- Run once in the Supabase SQL editor (project: claude-switcher). Safe to re-run.
--
-- Privacy: the app sends only a random install ID, app version, OS, CPU arch and
-- the NUMBER of accounts. No emails, names, IPs or account data are stored.
-- The anon (publishable) key can only call cs_track(); tables are not readable
-- with it. Reading stats needs the private stats key in cs_admin.

create table if not exists public.cs_installs (
  install_id    uuid primary key,
  first_seen    timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  activated_at  timestamptz,
  app_version   text,
  os            text,
  arch          text,
  account_count int not null default 0
);

create table if not exists public.cs_daily_active (
  install_id  uuid not null references public.cs_installs (install_id) on delete cascade,
  day         date not null,
  app_version text,
  primary key (install_id, day)
);

create table if not exists public.cs_admin (
  id        int primary key default 1 check (id = 1),
  stats_key text not null
);

-- RLS on, no policies: nobody can read or write these tables with the anon key.
alter table public.cs_installs     enable row level security;
alter table public.cs_daily_active enable row level security;
alter table public.cs_admin        enable row level security;
revoke all on public.cs_installs, public.cs_daily_active, public.cs_admin from anon, authenticated;

-- Private key for the stats page (generated here; copy it from cs_admin).
insert into public.cs_admin (id, stats_key)
values (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

-- Called by the app: install / activate / heartbeat (at most one row per install per day).
create or replace function public.cs_track(
  p_install_id uuid,
  p_event      text,
  p_version    text,
  p_os         text,
  p_arch       text,
  p_accounts   int
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  n int := least(greatest(coalesce(p_accounts, 0), 0), 1000);
begin
  if p_install_id is null or p_event not in ('install', 'activate', 'heartbeat') then
    raise exception 'invalid event';
  end if;

  insert into cs_installs (install_id, app_version, os, arch, account_count)
  values (p_install_id, left(p_version, 24), left(p_os, 16), left(p_arch, 16), n)
  on conflict (install_id) do update
    set last_seen     = now(),
        app_version   = excluded.app_version,
        os            = excluded.os,
        arch          = excluded.arch,
        account_count = excluded.account_count;

  -- "Activated" = finished setup: at least one account in the app.
  if p_event = 'activate' or n > 0 then
    update cs_installs set activated_at = coalesce(activated_at, now())
    where install_id = p_install_id;
  end if;

  insert into cs_daily_active (install_id, day, app_version)
  values (p_install_id, (now() at time zone 'utc')::date, left(p_version, 24))
  on conflict (install_id, day) do update set app_version = excluded.app_version;
end;
$$;

revoke all on function public.cs_track(uuid, text, text, text, text, int) from public;
grant execute on function public.cs_track(uuid, text, text, text, text, int) to anon;

-- Called by the stats page with the private key. Returns aggregates only.
create or replace function public.cs_stats(p_key text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  k      text;
  today  date := (now() at time zone 'utc')::date;
  result json;
begin
  select stats_key into k from cs_admin where id = 1;
  if k is null or p_key is distinct from k then
    raise exception 'invalid stats key' using errcode = '28000';
  end if;

  select json_build_object(
    'generated_at', now(),
    'installs',      (select count(*) from cs_installs),
    'activated',     (select count(*) from cs_installs where activated_at is not null),
    'new_today',     (select count(*) from cs_installs where first_seen >= today),
    'new_7d',        (select count(*) from cs_installs where first_seen >= today - 6),
    'dau',           (select count(*) from cs_daily_active where day = today),
    'wau',           (select count(distinct install_id) from cs_daily_active where day > today - 7),
    'mau',           (select count(distinct install_id) from cs_daily_active where day > today - 30),
    'avg_accounts',  (select round(avg(account_count)::numeric, 1) from cs_installs where activated_at is not null),
    'daily', (
      select coalesce(json_agg(d order by d.day), '[]'::json) from (
        select g::date as day,
          (select count(*) from cs_daily_active a where a.day = g::date) as active,
          (select count(*) from cs_installs i where (i.first_seen at time zone 'utc')::date = g::date) as installs,
          (select count(*) from cs_installs i where (i.activated_at at time zone 'utc')::date = g::date) as activations
        from generate_series(today - 29, today, interval '1 day') g
      ) d
    ),
    'versions', (
      select coalesce(json_agg(v order by v.count desc), '[]'::json) from (
        select coalesce(app_version, '?') as name, count(*) as count
        from cs_installs where last_seen > now() - interval '30 days'
        group by 1
      ) v
    ),
    'platforms', (
      select coalesce(json_agg(p order by p.count desc), '[]'::json) from (
        select coalesce(os, '?') || ' ' || coalesce(arch, '') as name, count(*) as count
        from cs_installs where last_seen > now() - interval '30 days'
        group by 1
      ) p
    ),
    'accounts', (
      select coalesce(json_agg(a order by a.sort), '[]'::json) from (
        select case when account_count >= 4 then '4+' else account_count::text end as name,
               least(account_count, 4) as sort, count(*) as count
        from cs_installs group by 1, 2
      ) a
    )
  ) into result;
  return result;
end;
$$;

revoke all on function public.cs_stats(text) from public;
grant execute on function public.cs_stats(text) to anon;
