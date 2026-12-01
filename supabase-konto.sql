-- Konten (Benutzername + Passwort, ohne E-Mail): einmal im Supabase "SQL Editor" ausführen.
-- Speichert pro Konto eine Sicherung aller App-Daten (Tagebuch, Gewicht, Produkte, Einstellungen, Battle-Zugang).
-- Passwörter werden nur als bcrypt-Hash gespeichert, Anmelde-Tokens nur als SHA-256-Hash.
-- Die Tabellen sind direkt nicht erreichbar; Zugriff nur über die Funktionen unten.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.kt_accounts (
  username   text primary key,              -- klein geschrieben, eindeutig
  display    text not null,                 -- so wie eingegeben
  pass_hash  text not null,
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.kt_account_tokens (
  token_hash text primary key,
  username   text not null references public.kt_accounts(username) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.kt_login_fails (
  username text not null,
  at       timestamptz not null default now()
);
create index if not exists kt_login_fails_idx on public.kt_login_fails (username, at);
alter table public.kt_accounts enable row level security;
alter table public.kt_account_tokens enable row level security;
alter table public.kt_login_fails enable row level security;
revoke all on public.kt_accounts, public.kt_account_tokens, public.kt_login_fails from anon, authenticated;

-- Hilfsfunktionen (nicht von außen aufrufbar)
create or replace function public.kt_new_token(p_user text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare t text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into kt_account_tokens (token_hash, username) values (encode(extensions.digest(t, 'sha256'), 'hex'), p_user);
  -- höchstens 10 angemeldete Geräte pro Konto
  delete from kt_account_tokens where username = p_user and token_hash not in
    (select token_hash from kt_account_tokens where username = p_user order by created_at desc limit 10);
  return t;
end $$;

create or replace function public.kt_check_token(p_user text, p_token text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_user, '')));
begin
  if not exists (select 1 from kt_account_tokens where username = u
                 and token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')) then
    raise exception 'not logged in';
  end if;
  return u;
end $$;
revoke all on function public.kt_new_token(text) from public, anon, authenticated;
revoke all on function public.kt_check_token(text, text) from public, anon, authenticated;

-- Konto erstellen → gibt Token zurück
create or replace function public.account_register(p_user text, p_pass text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_user, ''))); ts timestamptz := now();
begin
  if u !~ '^[a-z0-9._-]{3,20}$' then raise exception 'invalid username'; end if;
  if length(coalesce(p_pass, '')) < 6 or length(p_pass) > 72 then raise exception 'invalid password'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 8000000 then raise exception 'invalid data'; end if;
  if exists (select 1 from kt_accounts where username = u) then raise exception 'username taken'; end if;
  insert into kt_accounts (username, display, pass_hash, data, updated_at)
  values (u, trim(p_user), extensions.crypt(p_pass, extensions.gen_salt('bf', 10)), p_data, ts);
  return jsonb_build_object('token', kt_new_token(u), 'user', trim(p_user), 'updated_at', ts);
end $$;

-- Anmelden → Token + gespeicherte Daten
create or replace function public.account_login(p_user text, p_pass text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare u text := lower(trim(coalesce(p_user, ''))); a kt_accounts;
begin
  delete from kt_login_fails where at < now() - interval '1 day';
  if (select count(*) from kt_login_fails where username = u and at > now() - interval '15 minutes') >= 8 then
    return jsonb_build_object('error', 'too many attempts');
  end if;
  select * into a from kt_accounts where username = u;
  if a.username is null or a.pass_hash <> extensions.crypt(coalesce(p_pass, ''), a.pass_hash) then
    -- kein raise: sonst würde der Fehlversuch zurückgerollt und nie gezählt
    insert into kt_login_fails (username) values (u);
    return jsonb_build_object('error', 'wrong login');
  end if;
  delete from kt_login_fails where username = u;
  return jsonb_build_object('token', kt_new_token(u), 'user', a.display, 'data', a.data, 'updated_at', a.updated_at);
end $$;

-- Daten speichern. p_base = Stand, den das Gerät zuletzt kannte; neuerer Stand auf dem Server → 'conflict'
create or replace function public.account_save(p_user text, p_token text, p_data jsonb, p_base timestamptz)
returns timestamptz language plpgsql security definer set search_path = public, extensions as $$
declare u text := kt_check_token(p_user, p_token); ts timestamptz := now(); cur timestamptz;
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 8000000 then raise exception 'invalid data'; end if;
  select updated_at into cur from kt_accounts where username = u for update;
  if p_base is not null and cur > p_base + interval '1 millisecond' then raise exception 'conflict'; end if;
  update kt_accounts set data = p_data, updated_at = ts where username = u;
  return ts;
end $$;

-- Nur den Zeitstempel abfragen (günstig, um zu sehen, ob ein anderes Gerät etwas geändert hat)
create or replace function public.account_stamp(p_user text, p_token text)
returns timestamptz language plpgsql security definer set search_path = public, extensions as $$
declare u text := kt_check_token(p_user, p_token);
begin
  return (select updated_at from kt_accounts where username = u);
end $$;

create or replace function public.account_load(p_user text, p_token text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare u text := kt_check_token(p_user, p_token);
begin
  return (select jsonb_build_object('user', display, 'data', data, 'updated_at', updated_at) from kt_accounts where username = u);
end $$;

create or replace function public.account_logout(p_user text, p_token text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from kt_account_tokens where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
end $$;

create or replace function public.account_change_password(p_user text, p_token text, p_old text, p_new text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare u text := kt_check_token(p_user, p_token); h text;
begin
  if length(coalesce(p_new, '')) < 6 or length(p_new) > 72 then raise exception 'invalid password'; end if;
  select pass_hash into h from kt_accounts where username = u;
  if h <> extensions.crypt(coalesce(p_old, ''), h) then raise exception 'wrong login'; end if;
  update kt_accounts set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf', 10)) where username = u;
  -- andere Geräte abmelden
  delete from kt_account_tokens where username = u and token_hash <> encode(extensions.digest(p_token, 'sha256'), 'hex');
end $$;

create or replace function public.account_delete(p_user text, p_token text, p_pass text)
returns void language plpgsql security definer set search_path = public, extensions as $$
declare u text := kt_check_token(p_user, p_token); h text;
begin
  select pass_hash into h from kt_accounts where username = u;
  if h <> extensions.crypt(coalesce(p_pass, ''), h) then raise exception 'wrong login'; end if;
  delete from kt_accounts where username = u;
end $$;

grant execute on function public.account_register(text, text, jsonb) to anon;
grant execute on function public.account_login(text, text) to anon;
grant execute on function public.account_save(text, text, jsonb, timestamptz) to anon;
grant execute on function public.account_stamp(text, text) to anon;
grant execute on function public.account_load(text, text) to anon;
grant execute on function public.account_logout(text, text) to anon;
grant execute on function public.account_change_password(text, text, text, text) to anon;
grant execute on function public.account_delete(text, text, text) to anon;
