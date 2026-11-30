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
