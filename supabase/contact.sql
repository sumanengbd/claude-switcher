-- Claude Switcher — contact form messages (from the public landing page).
-- Run AFTER telemetry.sql (uses cs_client_hash, cs_bump, cs_auth). Safe to re-run.
--
-- Anyone can send a message with the public key (cs_contact). Only the owner can
-- read or manage them, with the private stats key (cs_inbox, cs_inbox_set).
-- The table itself is not readable or writable with the public key.

create table if not exists public.cs_messages (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  kind        text not null default 'other' check (kind in ('bug', 'feature', 'question', 'other')),
  name        text,
  email       text,
  message     text not null,
  app_version text,
  os          text,
  page        text,
  status      text not null default 'open' check (status in ('open', 'done'))
);
create index if not exists cs_messages_created on public.cs_messages (created_at desc);

alter table public.cs_messages enable row level security;
revoke all on public.cs_messages from anon, authenticated;

-- Public: send a message. Limits: 5 per sender per hour, 100 in total per day.
-- p_website is a hidden honeypot field; bots that fill it are ignored silently.
create or replace function public.cs_contact(
  p_kind        text,
  p_name        text,
  p_email       text,
  p_message     text,
  p_app_version text,
  p_os          text,
  p_page        text,
  p_website     text default null
) returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  who    text := cs_client_hash();
  ep     double precision := extract(epoch from now());
  v_hr   text := to_char(now() at time zone 'utc', 'YYYYMMDDHH24');
  v_day  text := to_char(now() at time zone 'utc', 'YYYYMMDD');
  msg    text := btrim(coalesce(p_message, ''));
  mail   text := nullif(btrim(coalesce(p_email, '')), '');
  v_kind text := lower(coalesce(p_kind, 'other'));
begin
  if coalesce(p_website, '') <> '' then
    return json_build_object('ok', true);
  end if;
  if length(msg) < 10 then
    return json_build_object('error', 'message too short');
  end if;
  if length(msg) > 4000 then
    return json_build_object('error', 'message too long');
  end if;
  if mail is not null and (length(mail) > 120 or mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    return json_build_object('error', 'invalid email');
  end if;
  if v_kind not in ('bug', 'feature', 'question', 'other') then
    v_kind := 'other';
  end if;

  if cs_bump('c:' || who || ':' || v_hr, interval '2 hours') > 5 then
    return json_build_object('error', 'too many messages',
      'retry_after', greatest(1, ceil(3600 - (ep - floor(ep / 3600) * 3600))::int));
  end if;
  if cs_bump('gc:' || v_day, interval '2 days') > 100 then
    return json_build_object('error', 'too many messages',
      'retry_after', greatest(1, ceil(86400 - (ep - floor(ep / 86400) * 86400))::int));
  end if;

  insert into cs_messages (kind, name, email, message, app_version, os, page)
  values (
    v_kind,
    nullif(left(btrim(coalesce(p_name, '')), 80), ''),
    mail,
    msg,
    nullif(left(btrim(coalesce(p_app_version, '')), 24), ''),
    nullif(left(btrim(coalesce(p_os, '')), 40), ''),
    nullif(left(btrim(coalesce(p_page, '')), 200), '')
  );
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.cs_contact(text, text, text, text, text, text, text, text) from public;
grant execute on function public.cs_contact(text, text, text, text, text, text, text, text) to anon;

-- Owner: newest 300 messages plus open count.
create or replace function public.cs_inbox(p_key text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  denied json := cs_auth(p_key);
begin
  if denied is not null then
    return denied;
  end if;
  return json_build_object(
    'open', (select count(*) from cs_messages where status = 'open'),
    'total', (select count(*) from cs_messages),
    'messages', (
      select coalesce(json_agg(m order by m.created_at desc), '[]'::json) from (
        select id, created_at, kind, name, email, message, app_version, os, page, status
        from cs_messages order by created_at desc limit 300
      ) m
    )
  );
end;
$$;

-- Owner: p_action is 'done', 'open' or 'delete'.
create or replace function public.cs_inbox_set(p_key text, p_id bigint, p_action text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  denied json := cs_auth(p_key);
begin
  if denied is not null then
    return denied;
  end if;
  if p_action = 'delete' then
    delete from cs_messages where id = p_id;
  elsif p_action in ('done', 'open') then
    update cs_messages set status = p_action where id = p_id;
  else
    return json_build_object('error', 'unknown action');
  end if;
  return json_build_object('ok', true);
end;
$$;

revoke all on function public.cs_inbox(text) from public;
grant execute on function public.cs_inbox(text) to anon;
revoke all on function public.cs_inbox_set(text, bigint, text) from public;
grant execute on function public.cs_inbox_set(text, bigint, text) to anon;
