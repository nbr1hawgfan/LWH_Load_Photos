-- LWH Load Photos — customer photo viewer (v1.0.0). Applied as Supabase migration "lp_viewer".
-- Read-only view of dock appointment photos (appt_appointments / appt_photos / bucket dock-photos) for ArcBest + CFMOTO.
-- Everything goes through the load-photos Edge Function (service role). These tables/functions are NOT exposed to anon.
--   Customers sign in with email + password (lp_users, managed by LWH dock admins inside the viewer).
--   LWH team signs in with their dock app name + PIN (appt_admins). Admins can manage customer logins.

create table if not exists public.lp_users (
  id serial primary key,
  name text not null,
  email text not null,
  company text not null default 'ArcBest',
  pw_hash text not null,
  must_change boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by text,
  last_login timestamptz
);
create unique index if not exists lp_users_email_idx on public.lp_users (lower(email));

create table if not exists public.lp_sessions (
  token_hash text primary key,
  user_id int references public.lp_users(id) on delete cascade,
  admin_id int references public.appt_admins(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists public.lp_login_failures (key text not null, at timestamptz not null default now());
create table if not exists public.lp_views (
  id bigserial primary key,
  at timestamptz not null default now(),
  who text, company text, kind text,
  action text not null,               -- login | search | load | zip | print | photo
  appt_id bigint, detail jsonb
);
create index if not exists lp_views_at_idx on public.lp_views (at desc);
-- search speed as volume grows
create index if not exists appt_appointments_start_idx on public.appt_appointments (start_at desc);

alter table public.lp_users enable row level security;
alter table public.lp_sessions enable row level security;
alter table public.lp_login_failures enable row level security;
alter table public.lp_views enable row level security;
revoke all on public.lp_users, public.lp_sessions, public.lp_login_failures, public.lp_views from anon, authenticated;

-- ---------- sign in ----------
create or replace function public.lp_login(p_email text, p_pw text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare u lp_users; v_tok text; k text := 'c:' || lower(trim(coalesce(p_email,'')));
begin
  if (select count(*) from lp_login_failures where key = k and at > now() - interval '15 minutes') >= 6 then
    return json_build_object('ok', false, 'error', 'locked', 'message', 'Too many tries. Wait 15 minutes and try again.');
  end if;
  select * into u from lp_users where lower(email) = lower(trim(p_email)) and active limit 1;
  if u.id is null or u.pw_hash <> crypt(coalesce(p_pw,''), u.pw_hash) then
    insert into lp_login_failures(key) values (k);
    return json_build_object('ok', false, 'error', 'bad_login', 'message', 'Email or password is not right.');
  end if;
  v_tok := encode(gen_random_bytes(24), 'hex');
  insert into lp_sessions(token_hash, user_id, expires_at) values (encode(digest(v_tok,'sha256'),'hex'), u.id, now() + interval '30 days');
  update lp_users set last_login = now() where id = u.id;
  delete from lp_sessions where expires_at < now();
  delete from lp_login_failures where at < now() - interval '1 day';
  insert into lp_views(who, company, kind, action) values (u.name, u.company, 'customer', 'login');
  return json_build_object('ok', true, 'token', v_tok, 'name', u.name, 'company', u.company, 'kind', 'customer', 'role', 'viewer', 'must_change', u.must_change);
end $$;

create or replace function public.lp_team_login(p_name text, p_pin text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare m appt_admins; v_tok text; k text := 't:' || lower(trim(coalesce(p_name,'')));
begin
  if (select count(*) from lp_login_failures where key = k and at > now() - interval '15 minutes') >= 5 then
    return json_build_object('ok', false, 'error', 'locked', 'message', 'Too many tries. Wait 15 minutes and try again.');
  end if;
  select * into m from appt_admins where lower(name) = lower(trim(p_name)) and active limit 1;
  if m.id is null or m.pin_hash <> crypt(coalesce(p_pin,''), m.pin_hash) then
    insert into lp_login_failures(key) values (k);
    return json_build_object('ok', false, 'error', 'bad_login', 'message', 'Name or PIN is not right.');
  end if;
  v_tok := encode(gen_random_bytes(24), 'hex');
  insert into lp_sessions(token_hash, admin_id, expires_at) values (encode(digest(v_tok,'sha256'),'hex'), m.id, now() + interval '30 days');
  insert into lp_views(who, company, kind, action) values (m.name, 'LWH', 'team', 'login');
  return json_build_object('ok', true, 'token', v_tok, 'name', m.name, 'company', 'Logistics Warehouse', 'kind', 'team', 'role', m.role, 'must_change', false);
end $$;

-- who is this token? kind = customer | team; role = viewer | admin
create or replace function public.lp_who(p_token text)
returns json language sql stable security definer set search_path to 'public', 'extensions' as $$
  select coalesce(
    (select json_build_object('kind', 'customer', 'id', u.id, 'name', u.name, 'company', u.company, 'role', 'viewer', 'must_change', u.must_change)
       from lp_sessions s join lp_users u on u.id = s.user_id
      where s.token_hash = encode(digest(coalesce(p_token,''),'sha256'),'hex') and s.expires_at > now() and u.active limit 1),
    (select json_build_object('kind', 'team', 'id', m.id, 'name', m.name, 'company', 'Logistics Warehouse', 'role', m.role, 'must_change', false)
       from lp_sessions s join appt_admins m on m.id = s.admin_id
      where s.token_hash = encode(digest(coalesce(p_token,''),'sha256'),'hex') and s.expires_at > now() and m.active limit 1))
$$;

create or replace function public.lp_logout(p_token text)
returns void language sql security definer set search_path to 'public', 'extensions' as $$
  delete from lp_sessions where token_hash = encode(digest(coalesce(p_token,''),'sha256'),'hex')
$$;

create or replace function public.lp_change_pw(p_user int, p_old text, p_new text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare u lp_users;
begin
  select * into u from lp_users where id = p_user and active;
  if u.id is null or u.pw_hash <> crypt(coalesce(p_old,''), u.pw_hash) then return json_build_object('ok', false, 'message', 'Current password is not right.'); end if;
  if length(coalesce(p_new,'')) < 8 then return json_build_object('ok', false, 'message', 'New password needs at least 8 characters.'); end if;
  update lp_users set pw_hash = crypt(p_new, gen_salt('bf')), must_change = false where id = u.id;
  return json_build_object('ok', true);
end $$;

-- ---------- customer login management (LWH dock admins) ----------
create or replace function public.lp_user_save(p jsonb, p_by text)
returns json language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare v_id int := nullif(p->>'id','')::int; v_email text := lower(trim(coalesce(p->>'email',''))); v_pw text := coalesce(p->>'password','');
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return json_build_object('ok', false, 'message', 'That email address does not look right.'); end if;
  if trim(coalesce(p->>'name','')) = '' then return json_build_object('ok', false, 'message', 'Name is required.'); end if;
  if v_pw <> '' and length(v_pw) < 8 then return json_build_object('ok', false, 'message', 'Password needs at least 8 characters.'); end if;
  if exists (select 1 from lp_users where lower(email) = v_email and id is distinct from v_id) then return json_build_object('ok', false, 'message', 'That email already has a login.'); end if;
  if v_id is null then
    if v_pw = '' then return json_build_object('ok', false, 'message', 'Set a starting password.'); end if;
    insert into lp_users(name, email, company, pw_hash, created_by) values (trim(p->>'name'), v_email, coalesce(nullif(trim(p->>'company'),''),'ArcBest'), crypt(v_pw, gen_salt('bf')), p_by) returning id into v_id;
  else
    update lp_users set name = trim(p->>'name'), email = v_email, company = coalesce(nullif(trim(p->>'company'),''), company),
      active = coalesce((p->>'active')::boolean, active),
      pw_hash = case when v_pw <> '' then crypt(v_pw, gen_salt('bf')) else pw_hash end,
      must_change = case when v_pw <> '' then true else must_change end
     where id = v_id;
    if coalesce((p->>'active')::boolean, true) = false or v_pw <> '' then delete from lp_sessions where user_id = v_id; end if;
  end if;
  return json_build_object('ok', true, 'id', v_id);
end $$;

-- ---------- search + one load (customer-safe fields only: no driver phone, contact info or team notes) ----------
create or replace function public.lp_load_json(a appt_appointments)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('id', a.id, 'conf_no', a.conf_no, 'direction', a.direction,
    'local_date', to_char(appt_local(a.start_at), 'YYYY-MM-DD'), 'local_time', to_char(appt_local(a.start_at), 'HH24:MI'),
    'status', a.status, 'ref_no', a.ref_no, 'carrier', coalesce(nullif(a.actual_carrier,''), a.carrier_name), 'booked_as', a.carrier_name,
    'scac', a.scac, 'trailer_type', a.trailer_type, 'trailer_no', a.trailer_no, 'seal_no', a.seal_no, 'door', a.door,
    'arrived_at', a.arrived_at, 'done_at', a.done_at, 'ship', appt_ship_json(appt_norm_ref(a.ref_no)))
$$;

create or replace function public.lp_search(p jsonb)
returns json language plpgsql stable security definer set search_path to 'public' as $$
declare v_from date := coalesce(nullif(p->>'from','')::date, (now() at time zone 'America/Chicago')::date - 30);
  v_to date := coalesce(nullif(p->>'to','')::date, (now() at time zone 'America/Chicago')::date);
  v_dir text := upper(coalesce(p->>'dir',''));
  v_q text := lower(trim(coalesce(p->>'q','')));
  v_dmg boolean := coalesce((p->>'damage')::boolean, false);
  v_lim int := least(greatest(coalesce((p->>'limit')::int, 60), 1), 200);
  v_off int := greatest(coalesce((p->>'offset')::int, 0), 0);
  v_total int; v_rows json;
begin
  if v_to < v_from then return json_build_object('ok', false, 'message', 'The end date is before the start date.'); end if;
  if v_to - v_from > 400 then return json_build_object('ok', false, 'message', 'Pick a range of 13 months or less.'); end if;
  with base as (
    select a.*,
      (select count(*) from appt_photos ph where ph.appt_id = a.id) as n_photos,
      exists (select 1 from appt_photos ph where ph.appt_id = a.id and ph.kind = 'damage') as has_dmg
    from appt_appointments a
    where appt_local(a.start_at)::date between v_from and v_to
      and a.status <> 'CANCELLED'
      and (v_dir not in ('IN','OUT') or a.direction = v_dir)
      and (v_q = '' or lower(a.conf_no) like '%' || v_q || '%' or lower(a.ref_no) like '%' || v_q || '%' or lower(a.trailer_no) like '%' || v_q || '%'
           or lower(a.seal_no) like '%' || v_q || '%' or lower(a.carrier_name) like '%' || v_q || '%' or lower(a.actual_carrier) like '%' || v_q || '%'
           or lower(a.scac) like '%' || v_q || '%'
           or exists (select 1 from appt_shipments s where s.ref_norm = appt_norm_ref(a.ref_no) and appt_norm_ref(a.ref_no) <> ''
                        and (lower(s.model) like '%' || v_q || '%' or lower(coalesce(s.ext_ref,'')) like '%' || v_q || '%' or lower(coalesce(s.origin,'')) like '%' || v_q || '%')))
  ), hit as (
    select * from base where n_photos > 0 and (not v_dmg or has_dmg)
  )
  select (select count(*) from hit),
    coalesce((select json_agg(lp_load_json((select x from appt_appointments x where x.id = h.id)) || jsonb_build_object('photos', h.n_photos, 'damage', h.has_dmg,
        'thumbs', (select coalesce(jsonb_agg(t.p), '[]'::jsonb) from (
            select coalesce(ph.thumb_path, case when ph.archived_at is null then ph.path end) p from appt_photos ph where ph.appt_id = h.id
             order by array_position(array['seal','open','load','damage','paperwork','other'], ph.kind), ph.taken_at limit 4) t where t.p is not null))
      order by h.start_at desc)
      from (select * from hit order by start_at desc limit v_lim offset v_off) h), '[]')
  into v_total, v_rows;
  return json_build_object('ok', true, 'total', v_total, 'items', v_rows, 'from', v_from, 'to', v_to);
end $$;

create or replace function public.lp_load(p_id bigint)
returns json language plpgsql stable security definer set search_path to 'public' as $$
declare a appt_appointments;
begin
  select * into a from appt_appointments where id = p_id and status <> 'CANCELLED';
  if a.id is null then return json_build_object('ok', false, 'message', 'Load not found.'); end if;
  return json_build_object('ok', true, 'load', lp_load_json(a), 'photos', coalesce((select json_agg(json_build_object('id', ph.id, 'kind', ph.kind, 'note', ph.note,
      'taken_by', ph.taken_by, 'taken_at', ph.taken_at, 'w', ph.w, 'h', ph.h, 'path', case when ph.archived_at is null then ph.path end,
      'thumb_path', ph.thumb_path, 'archived', ph.archived_at is not null) order by ph.taken_at) from appt_photos ph where ph.appt_id = a.id), '[]'));
end $$;

-- recent activity for LWH (who looked at / downloaded what)
create or replace function public.lp_activity(p_limit int default 200)
returns json language sql stable security definer set search_path to 'public' as $$
  select coalesce(json_agg(r), '[]') from (
    select v.at, v.who, v.company, v.kind, v.action, v.detail, a.conf_no, a.ref_no
      from lp_views v left join appt_appointments a on a.id = v.appt_id
     order by v.at desc limit least(greatest(p_limit,1),1000)) r
$$;

-- only the Edge Function (service role) may call these
do $g$ declare f text; begin
  foreach f in array array['lp_login(text,text)','lp_team_login(text,text)','lp_who(text)','lp_logout(text)','lp_change_pw(integer,text,text)',
    'lp_user_save(jsonb,text)','lp_load_json(appt_appointments)','lp_search(jsonb)','lp_load(bigint)','lp_activity(integer)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $g$;
