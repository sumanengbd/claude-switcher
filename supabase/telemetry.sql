-- Claude Switcher — anonymous install / activation stats.
-- Run in the Supabase SQL editor (project: claude-switcher). Safe to re-run.
--
-- Privacy: the app sends only a random install ID, app version, OS, CPU arch and
-- the NUMBER of accounts. From 1.3.2 it also sends p_info: system version,
-- language, region, installer/portable and which features are switched on. Only
-- for those calls the country (never a city) is saved, because only those
-- versions tell the user about it. No emails, names or account data are stored,
-- and IP addresses are never stored: to stop spam, a salted one-way fingerprint
-- of the sender is kept in cs_throttle for at most 2 days, then deleted.
--
-- Runs as one transaction: if anything fails, nothing changes.
--
-- Access: the anon (public) key can only call cs_track() and cs_stats().
-- Tables are not readable or writable with it. cs_stats() needs the private
-- stats key in cs_admin and limits wrong guesses.

begin;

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

alter table public.cs_installs
  add column if not exists country      text,
  add column if not exists os_version   text,
  add column if not exists lang         text,
  add column if not exists install_type text,
  add column if not exists features     text[],
  add column if not exists info_at      timestamptz;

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
alter table public.cs_admin
  add column if not exists ip_salt text not null
  default md5(gen_random_uuid()::text || gen_random_uuid()::text);

-- Short-lived counters for rate limits (keys hold a salted hash, never an IP).
create table if not exists public.cs_throttle (
  key        text primary key,
  count      int not null default 0,
  expires_at timestamptz not null
);
create index if not exists cs_throttle_expires on public.cs_throttle (expires_at);

-- RLS on, no policies: nobody can read or write these tables with the anon key.
alter table public.cs_installs     enable row level security;
alter table public.cs_daily_active enable row level security;
alter table public.cs_admin        enable row level security;
alter table public.cs_throttle     enable row level security;
revoke all on public.cs_installs, public.cs_daily_active, public.cs_admin, public.cs_throttle
  from anon, authenticated;

-- Private key for the stats page (generated here; change it with an UPDATE).
insert into public.cs_admin (id, stats_key)
values (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

-- New stats keys must be at least 10 characters (existing key is not rechecked).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cs_admin_key_len') then
    alter table public.cs_admin
      add constraint cs_admin_key_len check (length(stats_key) >= 10) not valid;
  end if;
end $$;

-- ---------- internal helpers (not callable with the anon key) ----------

-- Salted one-way fingerprint of the caller (from the request's forwarded IP).
create or replace function public.cs_client_hash()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  h   json := nullif(current_setting('request.headers', true), '')::json;
  ip  text;
  s   text;
begin
  ip := trim(split_part(coalesce(h ->> 'x-forwarded-for', h ->> 'cf-connecting-ip', 'unknown'), ',', 1));
  select ip_salt into s from cs_admin where id = 1;
  return md5(coalesce(s, '') || ':' || ip);
end;
$$;

-- Two-letter country of the caller, worked out by the network edge. Null when unknown.
create or replace function public.cs_client_country()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when c ~ '^[A-Z]{2}$' and c not in ('XX', 'T1') then c end
  from (select upper(nullif(current_setting('request.headers', true), '')::json ->> 'cf-ipcountry') as c) q;
$$;

-- Adds 1 to a counter and returns the new value. Also clears expired counters.
create or replace function public.cs_bump(p_key text, p_ttl interval)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  delete from cs_throttle where expires_at < now();
  insert into cs_throttle (key, count, expires_at)
  values (p_key, 1, now() + p_ttl)
  on conflict (key) do update set count = cs_throttle.count + 1
  returning count into n;
  return n;
end;
$$;

revoke all on function public.cs_client_hash() from public, anon, authenticated;
revoke all on function public.cs_client_country() from public, anon, authenticated;
revoke all on function public.cs_bump(text, interval) from public, anon, authenticated;

-- ---------- called by the app ----------

-- install / activate / heartbeat. Bad or excess calls are dropped silently.
-- p_info is optional, so versions before 1.3.2 keep working. The old 6-argument
-- version must go: with both, calls without p_info would be ambiguous.
drop function if exists public.cs_track(uuid, text, text, text, text, int);

create or replace function public.cs_track(
  p_install_id uuid,
  p_event      text,
  p_version    text,
  p_os         text,
  p_arch       text,
  p_accounts   int,
  p_info       jsonb default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  n      int := least(greatest(coalesce(p_accounts, 0), 0), 1000);
  who    text;
  v_day  text := to_char(now() at time zone 'utc', 'YYYYMMDD');
  v_hr   text := to_char(now() at time zone 'utc', 'YYYYMMDDHH24');
begin
  -- Only accept what a real build sends.
  if p_install_id is null
     or p_event not in ('install', 'activate', 'heartbeat')
     or coalesce(p_version, '') !~ '^\d{1,3}\.\d{1,3}\.\d{1,3}$'
     or coalesce(p_os, '') not in ('win32', 'darwin', 'linux')
     or coalesce(p_arch, '') not in ('x64', 'arm64', 'ia32') then
    return;
  end if;

  who := cs_client_hash();

  -- Any sender: at most 300 calls a day.
  if cs_bump('t:' || who || ':' || v_day, interval '2 days') > 300 then
    return;
  end if;

  -- New installs: at most 20 per sender a day and 500 in total an hour.
  if not exists (select 1 from cs_installs where install_id = p_install_id) then
    if cs_bump('n:' || who || ':' || v_day, interval '2 days') > 20 then
      return;
    end if;
    if cs_bump('gn:' || v_hr, interval '2 hours') > 500 then
      return;
    end if;
  end if;

  insert into cs_installs (install_id, app_version, os, arch, account_count)
  values (p_install_id, p_version, p_os, p_arch, n)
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

  -- Extra details (1.3.2+). Only known, well-formed values are kept.
  if jsonb_typeof(p_info) = 'object' and length(p_info::text) <= 2000 then
    update cs_installs set
      country = coalesce(
        cs_client_country(),
        case when upper(p_info ->> 'region') ~ '^[A-Z]{2}$' then upper(p_info ->> 'region') end,
        country),
      os_version   = case when p_info ->> 'os_version' ~ '^\d{1,3}(\.\d{1,6}){0,3}$' then p_info ->> 'os_version' end,
      lang         = case when p_info ->> 'lang' ~ '^[a-z]{2,3}$' then p_info ->> 'lang' end,
      install_type = case when p_info ->> 'install' in ('installer', 'portable') then p_info ->> 'install' end,
      features     = array(
        select k from unnest(array['auto_switch', 'schedule', 'hotkeys', 'auto_backup', 'cloud_backup',
          'locks', 'shared_setup', 'project_rules', 'tray_usage', 'start_at_login']) k
        where p_info -> 'features' ? k),
      info_at = now()
    where install_id = p_install_id;
  end if;

  insert into cs_daily_active (install_id, day, app_version)
  values (p_install_id, (now() at time zone 'utc')::date, p_version)
  on conflict (install_id, day) do update set app_version = excluded.app_version;
end;
$$;

revoke all on function public.cs_track(uuid, text, text, text, text, int, jsonb) from public;
grant execute on function public.cs_track(uuid, text, text, text, text, int, jsonb) to anon;

-- ---------- called by the stats page ----------

-- Checks the private stats key. Returns null when it is right, otherwise an
-- {"error": ...} reply. Errors are returned (not raised) so failed-guess counters
-- are saved. 5 wrong keys within 2 minutes lock that sender out for 30 seconds;
-- 100 wrong keys in total per hour lock everyone out until the hour ends. Replies
-- include retry_after (seconds) and attempts_left for the page's countdown.
create or replace function public.cs_auth(p_key text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  k       text;
  who     text := cs_client_hash();
  ep      double precision := extract(epoch from now());
  hr      text := to_char(now() at time zone 'utc', 'YYYYMMDDHH24');
  hr_s    int := greatest(1, ceil(3600 - (ep - floor(ep / 3600) * 3600))::int);
  lock_to timestamptz;
  fails   int;
begin
  select expires_at into lock_to from cs_throttle where key = 'lock:' || who and expires_at > now();
  if lock_to is not null then
    return json_build_object('error', 'too many attempts', 'attempts_left', 0,
      'retry_after', greatest(1, ceil(extract(epoch from lock_to - now()))::int));
  end if;
  if coalesce((select count from cs_throttle where key = 'gsf:' || hr and expires_at > now()), 0) >= 100 then
    return json_build_object('error', 'too many attempts', 'attempts_left', 0, 'retry_after', hr_s);
  end if;

  select stats_key into k from cs_admin where id = 1;
  if k is null or p_key is null or p_key is distinct from k then
    fails := cs_bump('sf:' || who, interval '2 minutes');
    perform cs_bump('gsf:' || hr, interval '2 hours');
    if fails >= 5 then
      delete from cs_throttle where key = 'sf:' || who;
      insert into cs_throttle (key, count, expires_at)
      values ('lock:' || who, 1, now() + interval '30 seconds')
      on conflict (key) do update set expires_at = excluded.expires_at;
      return json_build_object('error', 'invalid stats key', 'attempts_left', 0, 'retry_after', 30);
    end if;
    return json_build_object('error', 'invalid stats key', 'attempts_left', 5 - fails, 'retry_after', 0);
  end if;
  return null;
end;
$$;

revoke all on function public.cs_auth(text) from public, anon, authenticated;

-- Returns aggregates, or the {"error": ...} reply from cs_auth.
create or replace function public.cs_stats(p_key text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  today   date := (now() at time zone 'utc')::date;
  denied  json;
  result  json;
begin
  denied := cs_auth(p_key);
  if denied is not null then
    return denied;
  end if;

  select json_build_object(
    'generated_at', now(),
    'installs',      (select count(*) from cs_installs),
    'activated',     (select count(*) from cs_installs where activated_at is not null),
    'new_today',     (select count(*) from cs_installs where first_seen >= today),
    'new_7d',        (select count(*) from cs_installs where first_seen >= today - 6),
    'new_prev_7d',   (select count(*) from cs_installs where first_seen >= today - 13 and first_seen < today - 6),
    'wau_prev',      (select count(distinct install_id) from cs_daily_active where day > today - 14 and day <= today - 7),
    'info_total',    (select count(*) from cs_installs where info_at is not null and last_seen > now() - interval '30 days'),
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
        from generate_series(today - 89, today, interval '1 day') g
      ) d
    ),
    -- Of the installs old enough, how many were used again N or more days later.
    'retention', (
      select json_agg(json_build_object('days', n, 'eligible', eligible, 'back', back) order by n) from (
        select n, count(i.install_id) as eligible,
          count(i.install_id) filter (where exists (
            select 1 from cs_daily_active a
            where a.install_id = i.install_id and a.day >= (i.first_seen at time zone 'utc')::date + n)) as back
        from unnest(array[1, 7, 30]) n
        left join cs_installs i on (i.first_seen at time zone 'utc')::date <= today - n
        group by n
      ) q
    ),
    'countries', (
      select coalesce(json_agg(c order by c.count desc, c.name), '[]'::json) from (
        select country as name, count(*) as count from cs_installs
        where info_at is not null and last_seen > now() - interval '30 days' group by 1
      ) c
    ),
    'systems', (
      select coalesce(json_agg(s order by s.count desc), '[]'::json) from (
        select os, os_version as version, count(*) as count from cs_installs
        where info_at is not null and last_seen > now() - interval '30 days' group by 1, 2
      ) s
    ),
    'languages', (
      select coalesce(json_agg(l order by l.count desc, l.name), '[]'::json) from (
        select lang as name, count(*) as count from cs_installs
        where info_at is not null and last_seen > now() - interval '30 days' group by 1
      ) l
    ),
    'install_types', (
      select coalesce(json_agg(t order by t.count desc), '[]'::json) from (
        select install_type as name, count(*) as count from cs_installs
        where info_at is not null and last_seen > now() - interval '30 days' group by 1
      ) t
    ),
    'features', (
      select coalesce(json_agg(f order by f.count desc, f.name), '[]'::json) from (
        select k as name, count(*) as count from cs_installs, unnest(features) k
        where info_at is not null and last_seen > now() - interval '30 days' group by 1
      ) f
    ),
    -- Latest installs. Only the first 6 characters of the random ID.
    'recent', (
      select coalesce(json_agg(r order by r.last_seen desc), '[]'::json) from (
        select left(i.install_id::text, 6) as id, i.first_seen, i.last_seen, i.app_version as version,
          i.os, i.arch, i.os_version, i.country, i.account_count as accounts,
          (select count(*) from cs_daily_active a where a.install_id = i.install_id) as days_used
        from cs_installs i order by i.last_seen desc limit 50
      ) r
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

commit;

-- Tell the API about the changed function.
notify pgrst, 'reload schema';
