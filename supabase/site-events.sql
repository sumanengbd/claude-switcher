-- Claude Switcher: anonymous counters for the website (NOT INSTALLED YET).
-- Needs telemetry.sql and contact.sql first. To use it:
--   1. Run this file in the Supabase SQL editor.
--   2. Set COUNT_EVENTS = true in docs/assets/site.js.
--   3. Say so in the website's privacy answer.
--
-- Stores one number per day and combination, for example "12 downloads from the
-- hero button on Windows". No rows per visitor, no ID, no IP address, no country,
-- no names and no emails.

create table if not exists public.cs_site_counts (
  day       date not null default current_date,
  event     text not null,
  source    text not null default '',
  campaign  text not null default '',
  os        text not null default '',
  placement text not null default '',
  version   text not null default '',
  n         int  not null default 0,
  primary key (day, event, source, campaign, os, placement, version)
);
alter table public.cs_site_counts enable row level security;
revoke all on public.cs_site_counts from anon, authenticated;

-- Called by the website. Unknown events and anything over the limits are dropped silently.
create or replace function public.cs_site_event(
  p_event     text,
  p_source    text default '',
  p_campaign  text default '',
  p_os        text default '',
  p_placement text default '',
  p_version   text default ''
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  clean constant text := '[^a-z0-9._-]';
begin
  if p_event is null or p_event not in ('visit', 'demo_start', 'demo_switch', 'video_play', 'download',
      'notify_click', 'notify_sent', 'contact_open', 'github') then
    return;
  end if;
  -- One shared limit for everyone, so no visitor has to be recognised.
  if cs_bump('site-events-' || current_date, interval '1 day') > 20000 then
    return;
  end if;
  -- Stops made-up campaign names from filling the table.
  if (select count(*) from cs_site_counts where day = current_date) > 1000 then
    p_source := 'other'; p_campaign := ''; p_placement := ''; p_version := '';
  end if;
  insert into cs_site_counts (event, source, campaign, os, placement, version, n)
  values (
    p_event,
    left(regexp_replace(lower(coalesce(p_source, '')), clean, '', 'g'), 40),
    left(regexp_replace(lower(coalesce(p_campaign, '')), clean, '', 'g'), 40),
    case when p_os in ('win', 'mac', 'mobile', 'other') then p_os else 'other' end,
    left(regexp_replace(lower(coalesce(p_placement, '')), clean, '', 'g'), 40),
    left(regexp_replace(lower(coalesce(p_version, '')), clean, '', 'g'), 20),
    1
  )
  on conflict (day, event, source, campaign, os, placement, version)
  do update set n = cs_site_counts.n + 1;
end;
$$;

-- Owner only, with the private stats key: counts for the last p_days days.
create or replace function public.cs_site_stats(p_key text, p_days int default 30)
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
  return (
    select coalesce(json_agg(c order by c.day desc, c.n desc), '[]'::json)
    from cs_site_counts c
    where c.day > current_date - least(greatest(p_days, 1), 365)
  );
end;
$$;

revoke all on function public.cs_site_event(text, text, text, text, text, text) from public;
revoke all on function public.cs_site_stats(text, int) from public;
grant execute on function public.cs_site_event(text, text, text, text, text, text) to anon;
grant execute on function public.cs_site_stats(text, int) to anon;
