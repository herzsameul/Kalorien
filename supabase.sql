-- Kalorien-Battle: einmal im Supabase "SQL Editor" ausführen.
-- Die Tabelle ist direkt nicht erreichbar; Zugriff nur über die zwei Funktionen
-- und nur mit dem geheimen Battle-Code. Pro Battle maximal fünf Teilnehmer.

create table if not exists public.battle_days (
  team       text not null,
  member     text not null,
  name       text not null,
  day        date not null,
  kcal       int  not null default 0,
  protein    int  not null default 0,
  carbs      int  not null default 0,
  fat        int  not null default 0,
  goal       int  not null default 0,
  updated_at timestamptz not null default now(),
  primary key (team, member, day)
);
alter table public.battle_days enable row level security;
revoke all on public.battle_days from anon, authenticated;

create or replace function public.battle_push(p_team text, p_member text, p_name text, p_days jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_team !~ '^[A-Za-z0-9_-]{16,64}$' or length(p_member) > 64 then
    raise exception 'invalid input';
  end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) > 60 then
    raise exception 'invalid days';
  end if;
  if not exists (select 1 from battle_days where team = p_team and member = p_member)
     and (select count(distinct member) from battle_days where team = p_team) >= 5 then
    raise exception 'team full';
  end if;
  insert into battle_days (team, member, name, day, kcal, protein, carbs, fat, goal, updated_at)
  select p_team, p_member, left(coalesce(nullif(trim(p_name), ''), 'Ich'), 20), (d->>'day')::date,
         least(greatest((d->>'kcal')::int, 0), 20000), least(greatest((d->>'p')::int, 0), 2000),
         least(greatest((d->>'c')::int, 0), 3000), least(greatest((d->>'f')::int, 0), 2000),
         least(greatest((d->>'goal')::int, 0), 20000), now()
  from jsonb_array_elements(p_days) d
  on conflict (team, member, day) do update
    set name = excluded.name, kcal = excluded.kcal, protein = excluded.protein, carbs = excluded.carbs,
        fat = excluded.fat, goal = excluded.goal, updated_at = now();
  -- Name bei allen Tagen aktuell halten
  update battle_days set name = left(coalesce(nullif(trim(p_name), ''), 'Ich'), 20)
   where team = p_team and member = p_member;
end $$;

create or replace function public.battle_pull(p_team text, p_from date)
returns table (member text, name text, day date, kcal int, protein int, carbs int, fat int, goal int)
language sql security definer set search_path = public as $$
  select member, name, day, kcal, protein, carbs, fat, goal
  from battle_days
  where team = p_team and p_team ~ '^[A-Za-z0-9_-]{16,64}$' and day >= p_from
  order by day;
$$;

revoke all on function public.battle_push(text, text, text, jsonb) from public;
revoke all on function public.battle_pull(text, date) from public;
grant execute on function public.battle_push(text, text, text, jsonb) to anon;
grant execute on function public.battle_pull(text, date) to anon;

-- ===== Profilbilder (Version 3.3) =====
create table if not exists public.battle_profiles (
  team text not null, member text not null, avatar text, color text, updated_at timestamptz not null default now(),
  primary key (team, member)
);
alter table public.battle_profiles enable row level security;
revoke all on public.battle_profiles from anon, authenticated;

create or replace function public.battle_profile_set(p_team text, p_member text, p_avatar text, p_color text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_team !~ '^[A-Za-z0-9_-]{16,64}$' or length(p_member) > 64 then raise exception 'invalid input'; end if;
  if length(coalesce(p_avatar, '')) > 60000 then raise exception 'avatar too large'; end if;
  if coalesce(p_avatar, '') <> '' and p_avatar !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid avatar'; end if;
  if coalesce(p_color, '') <> '' and p_color !~ '^#[0-9a-fA-F]{6}$' then raise exception 'invalid color'; end if;
  if not exists (select 1 from battle_days where team = p_team and member = p_member) then raise exception 'not a member'; end if;
  insert into battle_profiles (team, member, avatar, color, updated_at)
  values (p_team, p_member, nullif(p_avatar, ''), nullif(p_color, ''), now())
  on conflict (team, member) do update set avatar = excluded.avatar, color = excluded.color, updated_at = now();
end $$;

create or replace function public.battle_profiles_get(p_team text)
returns table (member text, avatar text, color text)
language sql security definer set search_path = public as $$
  select member, avatar, color from battle_profiles where team = p_team and p_team ~ '^[A-Za-z0-9_-]{16,64}$';
$$;

revoke all on function public.battle_profile_set(text, text, text, text) from public;
revoke all on function public.battle_profiles_get(text) from public;
grant execute on function public.battle_profile_set(text, text, text, text) to anon;
grant execute on function public.battle_profiles_get(text) to anon;

-- ===== Stories (Version 3.4): Essensfotos, 24 Stunden sichtbar =====
create table if not exists public.battle_stories (
  id uuid primary key default gen_random_uuid(),
  team text not null, member text not null, image text not null, caption text, kcal int,
  created_at timestamptz not null default now()
);
create index if not exists battle_stories_team_idx on public.battle_stories (team, created_at);
alter table public.battle_stories enable row level security;
revoke all on public.battle_stories from anon, authenticated;

create or replace function public.battle_story_add(p_team text, p_member text, p_image text, p_caption text, p_kcal int)
returns uuid language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  if p_team !~ '^[A-Za-z0-9_-]{16,64}$' or length(p_member) > 64 then raise exception 'invalid input'; end if;
  if length(p_image) > 450000 or p_image !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid image'; end if;
  if not exists (select 1 from battle_days where team = p_team and member = p_member) then raise exception 'not a member'; end if;
  delete from battle_stories where created_at < now() - interval '24 hours';
  if (select count(*) from battle_stories where team = p_team and member = p_member) >= 20 then raise exception 'too many stories'; end if;
  insert into battle_stories (team, member, image, caption, kcal)
  values (p_team, p_member, p_image, left(coalesce(p_caption, ''), 120), least(greatest(p_kcal, 0), 20000))
  returning id into new_id;
  return new_id;
end $$;

create or replace function public.battle_story_list(p_team text)
returns table (id uuid, member text, caption text, kcal int, created_at timestamptz)
language sql security definer set search_path = public as $$
  select id, member, caption, kcal, created_at from battle_stories
  where team = p_team and p_team ~ '^[A-Za-z0-9_-]{16,64}$' and created_at > now() - interval '24 hours'
  order by created_at;
$$;

create or replace function public.battle_story_image(p_team text, p_id uuid)
returns text language sql security definer set search_path = public as $$
  select image from battle_stories where team = p_team and id = p_id and created_at > now() - interval '24 hours';
$$;

create or replace function public.battle_story_delete(p_team text, p_member text, p_id uuid)
returns void language sql security definer set search_path = public as $$
  delete from battle_stories where team = p_team and member = p_member and id = p_id;
$$;

revoke all on function public.battle_story_add(text, text, text, text, int) from public;
revoke all on function public.battle_story_list(text) from public;
revoke all on function public.battle_story_image(text, uuid) from public;
revoke all on function public.battle_story_delete(text, text, uuid) from public;
grant execute on function public.battle_story_add(text, text, text, text, int) to anon;
grant execute on function public.battle_story_list(text) to anon;
grant execute on function public.battle_story_image(text, uuid) to anon;
grant execute on function public.battle_story_delete(text, text, uuid) to anon;

-- ===== Gruppenchat, Story-Likes, Admin (Version 3.5) =====
create table if not exists public.battle_member_keys (team text not null, member text not null, key text not null, created_at timestamptz not null default now(), primary key (team, member));
create table if not exists public.battle_admins (team text primary key, member text not null, created_at timestamptz not null default now());
create table if not exists public.battle_bans (team text not null, member text not null, created_at timestamptz not null default now(), primary key (team, member));
create table if not exists public.battle_story_likes (story_id uuid not null references public.battle_stories(id) on delete cascade, member text not null, created_at timestamptz not null default now(), primary key (story_id, member));
create table if not exists public.battle_chat (
  id uuid primary key default gen_random_uuid(),
  team text not null, sender text not null, kind text not null default 'text', body text, story_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists battle_chat_team_idx on public.battle_chat (team, created_at);
alter table public.battle_member_keys enable row level security;
alter table public.battle_admins enable row level security;
alter table public.battle_bans enable row level security;
alter table public.battle_story_likes enable row level security;
alter table public.battle_chat enable row level security;
revoke all on public.battle_member_keys, public.battle_admins, public.battle_bans, public.battle_story_likes, public.battle_chat from anon, authenticated;

-- Prüft Mitgliedschaft + geheimen Geräteschlüssel (beim ersten Aufruf wird der Schlüssel gemerkt)
create or replace function public.battle_auth(p_team text, p_member text, p_key text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_team !~ '^[A-Za-z0-9_-]{16,64}$' or length(p_member) > 64 or coalesce(p_key, '') !~ '^[A-Za-z0-9_-]{20,64}$' then raise exception 'invalid input'; end if;
  if exists (select 1 from battle_bans where team = p_team and member = p_member) then raise exception 'kicked'; end if;
  if not exists (select 1 from battle_days where team = p_team and member = p_member) then raise exception 'not a member'; end if;
  insert into battle_member_keys (team, member, key) values (p_team, p_member, p_key) on conflict (team, member) do nothing;
  if not exists (select 1 from battle_member_keys where team = p_team and member = p_member and key = p_key) then raise exception 'wrong key'; end if;
end $$;
revoke all on function public.battle_auth(text, text, text) from public;

-- Rausgeworfene Geräte können keine Daten mehr senden
create or replace function public.battle_push(p_team text, p_member text, p_name text, p_days jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_team !~ '^[A-Za-z0-9_-]{16,64}$' or length(p_member) > 64 then raise exception 'invalid input'; end if;
  if exists (select 1 from battle_bans where team = p_team and member = p_member) then raise exception 'kicked'; end if;
  if jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) > 60 then raise exception 'invalid days'; end if;
  if not exists (select 1 from battle_days where team = p_team and member = p_member)
     and (select count(distinct member) from battle_days where team = p_team) >= 5 then
    raise exception 'team full';
  end if;
  insert into battle_days (team, member, name, day, kcal, protein, carbs, fat, goal, updated_at)
  select p_team, p_member, left(coalesce(nullif(trim(p_name), ''), 'Ich'), 20), (d->>'day')::date,
         least(greatest((d->>'kcal')::int, 0), 20000), least(greatest((d->>'p')::int, 0), 2000),
         least(greatest((d->>'c')::int, 0), 3000), least(greatest((d->>'f')::int, 0), 2000),
         least(greatest((d->>'goal')::int, 0), 20000), now()
  from jsonb_array_elements(p_days) d
  on conflict (team, member, day) do update
    set name = excluded.name, kcal = excluded.kcal, protein = excluded.protein, carbs = excluded.carbs,
        fat = excluded.fat, goal = excluded.goal, updated_at = now();
  update battle_days set name = left(coalesce(nullif(trim(p_name), ''), 'Ich'), 20)
   where team = p_team and member = p_member;
end $$;

create or replace function public.battle_story_list2(p_team text, p_member text)
returns table (id uuid, member text, caption text, kcal int, created_at timestamptz, likes int, liked boolean, likers text[])
language sql security definer set search_path = public as $$
  select s.id, s.member, s.caption, s.kcal, s.created_at,
    (select count(*)::int from battle_story_likes l where l.story_id = s.id),
    exists (select 1 from battle_story_likes l where l.story_id = s.id and l.member = p_member),
    array(select l.member from battle_story_likes l where l.story_id = s.id order by l.created_at)
  from battle_stories s
  where s.team = p_team and p_team ~ '^[A-Za-z0-9_-]{16,64}$' and s.created_at > now() - interval '24 hours'
  order by s.created_at;
$$;

create or replace function public.battle_story_like(p_team text, p_member text, p_key text, p_story uuid, p_like boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner text;
begin
  perform battle_auth(p_team, p_member, p_key);
  select member into v_owner from battle_stories where id = p_story and team = p_team;
  if v_owner is null then raise exception 'story not found'; end if;
  if p_like then
    insert into battle_story_likes (story_id, member) values (p_story, p_member) on conflict do nothing;
    if found and v_owner <> p_member then
      insert into battle_chat (team, sender, kind, story_id) values (p_team, p_member, 'like', p_story);
    end if;
  else
    delete from battle_story_likes where story_id = p_story and member = p_member;
    delete from battle_chat where team = p_team and sender = p_member and kind = 'like' and story_id = p_story;
  end if;
end $$;

-- Story löschen: eigene oder (als Admin) jede
create or replace function public.battle_story_remove(p_team text, p_member text, p_key text, p_story uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  delete from battle_stories where team = p_team and id = p_story
    and (member = p_member or exists (select 1 from battle_admins a where a.team = p_team and a.member = p_member));
end $$;

create or replace function public.battle_chat_send(p_team text, p_member text, p_key text, p_body text, p_story uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  perform battle_auth(p_team, p_member, p_key);
  if length(trim(coalesce(p_body, ''))) = 0 or length(p_body) > 1000 then raise exception 'invalid message'; end if;
  if (select count(*) from battle_chat c where c.team = p_team and c.sender = p_member and c.created_at > now() - interval '1 minute') >= 30 then raise exception 'too many messages'; end if;
  delete from battle_chat where created_at < now() - interval '60 days';
  insert into battle_chat (team, sender, kind, body, story_id)
  values (p_team, p_member, case when p_story is null then 'text' else 'story_reply' end, p_body, p_story)
  returning id into new_id;
  return new_id;
end $$;

create or replace function public.battle_chat_list(p_team text, p_member text, p_key text, p_since timestamptz)
returns table (id uuid, sender text, kind text, body text, story_id uuid, created_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return query select c.id, c.sender, c.kind, c.body, c.story_id, c.created_at
    from battle_chat c where c.team = p_team and c.created_at > p_since order by c.created_at limit 500;
end $$;

-- Nachricht löschen: eigene oder (als Admin) jede
create or replace function public.battle_chat_delete(p_team text, p_member text, p_key text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  delete from battle_chat where team = p_team and id = p_id
    and (sender = p_member or exists (select 1 from battle_admins a where a.team = p_team and a.member = p_member));
end $$;

create or replace function public.battle_admin_get(p_team text)
returns text language sql security definer set search_path = public as $$
  select member from battle_admins where team = p_team;
$$;

-- Wer zuerst tippt, wird Admin (nur solange es noch keinen gibt)
create or replace function public.battle_admin_claim(p_team text, p_member text, p_key text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  insert into battle_admins (team, member) values (p_team, p_member) on conflict (team) do nothing;
  if not found then raise exception 'admin exists'; end if;
end $$;

create or replace function public.battle_admin_members(p_team text, p_member text, p_key text)
returns table (member text, name text, last_active timestamptz, days int)
language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  if not exists (select 1 from battle_admins a where a.team = p_team and a.member = p_member) then raise exception 'not admin'; end if;
  return query select d.member, max(d.name), max(d.updated_at), count(*)::int
    from battle_days d where d.team = p_team group by d.member;
end $$;

-- Mitglied entfernen (nur Admin): Gerät sperren, Daten aus dem Battle löschen
create or replace function public.battle_admin_kick(p_team text, p_member text, p_key text, p_target text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  if not exists (select 1 from battle_admins a where a.team = p_team and a.member = p_member) then raise exception 'not admin'; end if;
  if p_target = p_member then raise exception 'cannot kick yourself'; end if;
  insert into battle_bans (team, member) values (p_team, p_target) on conflict do nothing;
  delete from battle_days where team = p_team and member = p_target;
  delete from battle_profiles where team = p_team and member = p_target;
  delete from battle_stories where team = p_team and member = p_target;
  delete from battle_story_likes l using battle_stories s where l.story_id = s.id and s.team = p_team and l.member = p_target;
  delete from battle_chat where team = p_team and sender = p_target;
  delete from battle_member_keys where team = p_team and member = p_target;
  delete from battle_weights where team = p_team and member = p_target;
  delete from battle_progress where team = p_team and member = p_target;
end $$;

revoke all on function public.battle_story_list2(text, text) from public;
revoke all on function public.battle_story_like(text, text, text, uuid, boolean) from public;
revoke all on function public.battle_story_remove(text, text, text, uuid) from public;
revoke all on function public.battle_chat_send(text, text, text, text, uuid) from public;
revoke all on function public.battle_chat_list(text, text, text, timestamptz) from public;
revoke all on function public.battle_chat_delete(text, text, text, uuid) from public;
revoke all on function public.battle_admin_get(text) from public;
revoke all on function public.battle_admin_claim(text, text, text) from public;
revoke all on function public.battle_admin_members(text, text, text) from public;
revoke all on function public.battle_admin_kick(text, text, text, text) from public;
grant execute on function public.battle_story_list2(text, text) to anon;
grant execute on function public.battle_story_like(text, text, text, uuid, boolean) to anon;
grant execute on function public.battle_story_remove(text, text, text, uuid) to anon;
grant execute on function public.battle_chat_send(text, text, text, text, uuid) to anon;
grant execute on function public.battle_chat_list(text, text, text, timestamptz) to anon;
grant execute on function public.battle_chat_delete(text, text, text, uuid) to anon;
grant execute on function public.battle_admin_get(text) to anon;
grant execute on function public.battle_admin_claim(text, text, text) to anon;
grant execute on function public.battle_admin_members(text, text, text) to anon;
grant execute on function public.battle_admin_kick(text, text, text, text) to anon;

-- ================= v3.11: Gewicht im Battle teilen (Vergleich im Gewichtsverlauf) =================
create table if not exists public.battle_weights (
  team text not null,
  member text not null,
  day date not null,
  kg numeric(5,1) not null check (kg between 20 and 400),
  updated_at timestamptz not null default now(),
  primary key (team, member, day)
);
alter table public.battle_weights enable row level security;
revoke all on public.battle_weights from anon, authenticated;

-- Eigene Gewichtseinträge hochladen. kg = null löscht den Tag, p_clear löscht vorher alle eigenen.
create or replace function public.battle_weight_push(p_team text, p_member text, p_key text, p_weights jsonb, p_clear boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  if jsonb_typeof(p_weights) <> 'array' or jsonb_array_length(p_weights) > 500 then raise exception 'invalid weights'; end if;
  if p_clear then delete from battle_weights where team = p_team and member = p_member; end if;
  delete from battle_weights w using jsonb_array_elements(p_weights) e
   where w.team = p_team and w.member = p_member and w.day = (e->>'day')::date and (e->>'kg') is null;
  insert into battle_weights (team, member, day, kg, updated_at)
  select p_team, p_member, (e->>'day')::date, round((e->>'kg')::numeric, 1), now()
  from jsonb_array_elements(p_weights) e
  where (e->>'kg') is not null and (e->>'kg')::numeric between 20 and 400
  on conflict (team, member, day) do update set kg = excluded.kg, updated_at = now();
end $$;

-- Gewichtsverläufe aller Mitglieder (nur für Mitglieder mit gültigem Geräteschlüssel)
create or replace function public.battle_weight_pull(p_team text, p_member text, p_key text)
returns table (member text, day date, kg numeric)
language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return query select w.member, w.day, w.kg from battle_weights w where w.team = p_team order by w.member, w.day;
end $$;

revoke all on function public.battle_weight_push(text, text, text, jsonb, boolean) from public;
revoke all on function public.battle_weight_pull(text, text, text) from public;
grant execute on function public.battle_weight_push(text, text, text, jsonb, boolean) to anon;
grant execute on function public.battle_weight_pull(text, text, text) to anon;

-- ================= v3.13: Progress-Bilder im Battle =================
-- Bilder liegen (wie bei den Stories) komprimiert als data-URL in der Datenbank:
-- image = groß (max. ~1080 px), thumb = klein für die Timeline (~600 px).
create table if not exists public.battle_progress (
  id uuid primary key default gen_random_uuid(),
  team text not null,
  member text not null,
  day date not null,
  caption text not null default '',
  ratio real not null default 0.75,
  image text not null,
  thumb text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists battle_progress_team_idx on public.battle_progress (team, day desc);
alter table public.battle_progress enable row level security;
revoke all on public.battle_progress from anon, authenticated;

create or replace function public.battle_progress_add(p_team text, p_member text, p_key text, p_day date, p_caption text, p_ratio real, p_image text, p_thumb text)
returns uuid language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  perform battle_auth(p_team, p_member, p_key);
  if length(p_image) > 450000 or p_image !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid image'; end if;
  if length(p_thumb) > 120000 or p_thumb !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid image'; end if;
  if p_day > current_date + 1 or p_day < date '2000-01-01' then raise exception 'invalid day'; end if;
  if (select count(*) from battle_progress where team = p_team and member = p_member) >= 300 then raise exception 'too many'; end if;
  insert into battle_progress (team, member, day, caption, ratio, image, thumb)
  values (p_team, p_member, p_day, left(coalesce(p_caption, ''), 200), least(greatest(coalesce(p_ratio, 0.75), 0.2), 5), p_image, p_thumb)
  returning id into new_id;
  return new_id;
end $$;

-- Liste ohne Bilder (klein); Bilder werden einzeln nachgeladen
create or replace function public.battle_progress_list(p_team text, p_member text, p_key text)
returns table (id uuid, member text, day date, caption text, ratio real, created_at timestamptz, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return query select g.id, g.member, g.day, g.caption, g.ratio, g.created_at, g.updated_at
    from battle_progress g where g.team = p_team order by g.day desc, g.created_at desc;
end $$;

create or replace function public.battle_progress_image(p_team text, p_member text, p_key text, p_id uuid, p_full boolean)
returns text language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return (select case when p_full then g.image else g.thumb end from battle_progress g where g.team = p_team and g.id = p_id);
end $$;

-- Nur eigene Einträge: Text/Datum ändern oder löschen
create or replace function public.battle_progress_update(p_team text, p_member text, p_key text, p_id uuid, p_day date, p_caption text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  if p_day > current_date + 1 or p_day < date '2000-01-01' then raise exception 'invalid day'; end if;
  update battle_progress set day = p_day, caption = left(coalesce(p_caption, ''), 200), updated_at = now()
   where team = p_team and member = p_member and id = p_id;
  if not found then raise exception 'not yours'; end if;
end $$;

create or replace function public.battle_progress_delete(p_team text, p_member text, p_key text, p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  delete from battle_progress where team = p_team and member = p_member and id = p_id;
  if not found then raise exception 'not yours'; end if;
end $$;

revoke all on function public.battle_progress_add(text, text, text, date, text, real, text, text) from public;
revoke all on function public.battle_progress_list(text, text, text) from public;
revoke all on function public.battle_progress_image(text, text, text, uuid, boolean) from public;
revoke all on function public.battle_progress_update(text, text, text, uuid, date, text) from public;
revoke all on function public.battle_progress_delete(text, text, text, uuid) from public;
grant execute on function public.battle_progress_add(text, text, text, date, text, real, text, text) to anon;
grant execute on function public.battle_progress_list(text, text, text) to anon;
grant execute on function public.battle_progress_image(text, text, text, uuid, boolean) to anon;
grant execute on function public.battle_progress_update(text, text, text, uuid, date, text) to anon;
grant execute on function public.battle_progress_delete(text, text, text, uuid) to anon;

-- ================= v3.14: Progress-Update mit zwei Bildern (Vorher + Nachher) =================
alter table public.battle_progress add column if not exists image2 text;
alter table public.battle_progress add column if not exists thumb2 text;
alter table public.battle_progress add column if not exists ratio2 real;

create or replace function public.battle_progress_add2(p_team text, p_member text, p_key text, p_day date, p_caption text,
  p_ratio real, p_image text, p_thumb text, p_ratio2 real, p_image2 text, p_thumb2 text)
returns uuid language plpgsql security definer set search_path = public as $$
declare new_id uuid;
begin
  new_id := battle_progress_add(p_team, p_member, p_key, p_day, p_caption, p_ratio, p_image, p_thumb);
  if p_image2 is not null then
    if length(p_image2) > 450000 or p_image2 !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid image'; end if;
    if length(p_thumb2) > 120000 or p_thumb2 !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'invalid image'; end if;
    update battle_progress set image2 = p_image2, thumb2 = p_thumb2, ratio2 = least(greatest(coalesce(p_ratio2, 0.75), 0.2), 5) where id = new_id;
  end if;
  return new_id;
end $$;

create or replace function public.battle_progress_list2(p_team text, p_member text, p_key text)
returns table (id uuid, member text, day date, caption text, ratio real, ratio2 real, created_at timestamptz, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return query select g.id, g.member, g.day, g.caption, g.ratio, case when g.image2 is null then null else g.ratio2 end, g.created_at, g.updated_at
    from battle_progress g where g.team = p_team order by g.day desc, g.created_at desc;
end $$;

-- p_second = true liefert das zweite Bild (Nachher)
create or replace function public.battle_progress_image2(p_team text, p_member text, p_key text, p_id uuid, p_full boolean, p_second boolean)
returns text language plpgsql security definer set search_path = public as $$
begin
  perform battle_auth(p_team, p_member, p_key);
  return (select case when p_second then (case when p_full then g.image2 else g.thumb2 end)
                      else (case when p_full then g.image else g.thumb end) end
          from battle_progress g where g.team = p_team and g.id = p_id);
end $$;

revoke all on function public.battle_progress_add2(text, text, text, date, text, real, text, text, real, text, text) from public;
revoke all on function public.battle_progress_list2(text, text, text) from public;
revoke all on function public.battle_progress_image2(text, text, text, uuid, boolean, boolean) from public;
grant execute on function public.battle_progress_add2(text, text, text, date, text, real, text, text, real, text, text) to anon;
grant execute on function public.battle_progress_list2(text, text, text) to anon;
grant execute on function public.battle_progress_image2(text, text, text, uuid, boolean, boolean) to anon;
