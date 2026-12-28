-- Bluff da Semana: tabelas, regras de acesso e funções (fases 1 a 3).
-- Ninguém escreve diretamente nas tabelas: tudo passa por funções que validam.

create schema if not exists private;

create table private.roster (
  username text primary key, display_name text not null,
  is_admin boolean not null default false, is_abroad boolean not null default false);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  username text not null,
  display_name text not null check (length(trim(display_name)) between 1 and 30),
  is_admin boolean not null default false,
  is_abroad boolean not null default false,
  active boolean not null default false,
  turn_order double precision not null default random());

create table public.settings (
  id int primary key default 1 check (id = 1),
  departure_date date not null default '2026-12-30',
  reunion_date date);
insert into public.settings default values;

create table public.phrases (
  day int primary key check (day > 0),
  text text not null check (length(trim(text)) between 1 and 200));

create table public.turns (
  id bigint generated always as identity primary key,
  player_id uuid not null references public.players(id),
  status text not null default 'pending' check (status in ('pending','used','skipped')));

create table public.rounds (
  id uuid primary key default gen_random_uuid(),
  number int not null,
  narrator_id uuid not null references public.players(id),
  turn_id bigint references public.turns(id) on delete set null,
  status text not null default 'writing' check (status in ('writing','betting','revealed')),
  opened_at timestamptz not null default now(),
  revealed_at timestamptz);
create unique index uma_ronda_aberta on public.rounds ((true)) where status <> 'revealed';

create table public.stories (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.rounds(id) on delete cascade,
  position int not null check (position between 1 and 3),
  title text not null default '' check (length(title) <= 80),
  body text not null default '' check (length(body) <= 2000),
  story_date date,
  place text not null default '' check (length(place) <= 80),
  photo_path text,
  unique (round_id, position));

-- A resposta certa vive numa tabela à parte, fechada até à revelação.
create table public.story_secrets (
  story_id uuid primary key references public.stories(id) on delete cascade,
  is_lie boolean not null);

create table public.bets (
  round_id uuid not null references public.rounds(id) on delete cascade,
  player_id uuid not null references public.players(id),
  story_id uuid not null references public.stories(id) on delete cascade,
  points int not null check (points between 1 and 3),
  primary key (round_id, player_id));

create table public.rarity_votes (
  story_id uuid not null references public.stories(id) on delete cascade,
  player_id uuid not null references public.players(id),
  rarity int not null check (rarity between 1 and 3),
  primary key (story_id, player_id));

-- ---------- Ajudas internas ----------
create function private.me() returns uuid language sql stable security definer set search_path = '' as
$$ select id from public.players where user_id = auth.uid() and active $$;

create function private.is_admin() returns boolean language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.players where user_id = auth.uid() and active and is_admin) $$;

create function private.need_member() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid := private.me();
begin
  if v is null then raise exception 'A tua conta ainda não está ativa.'; end if;
  return v;
end $$;

create function private.need_admin() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'Só o administrador pode fazer isto.'; end if;
end $$;

-- Cada conta criada no Supabase ganha um jogador. Fora da lista inicial, espera ativação.
create function private.new_user() returns trigger language plpgsql security definer set search_path = '' as $$
declare u text := lower(split_part(coalesce(new.email, 'jogador'), '@', 1)); r private.roster;
begin
  select * into r from private.roster where username = u;
  insert into public.players (user_id, username, display_name, is_admin, is_abroad, active)
  values (new.id, u, coalesce(r.display_name, left(initcap(u), 30)), coalesce(r.is_admin, false),
          coalesce(r.is_abroad, false), r.username is not null)
  on conflict (user_id) do nothing;
  return new;
end $$;
create trigger bluff_new_user after insert on auth.users for each row execute function private.new_user();

-- Se o grupo mudar, as próximas vezes são recalculadas.
create function private.reset_turns() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.turns where status = 'pending';
  return null;
end $$;
create trigger players_added after insert on public.players for each statement execute function private.reset_turns();
create trigger players_changed after update of active, is_abroad on public.players
  for each statement execute function private.reset_turns();

-- Ciclo: quem está fora, depois dois dos que ficam, e repete.
create function private.fill_turns() returns void language plpgsql security definer set search_path = '' as $$
declare v_abroad uuid; v_last bigint; v_home int; v_next uuid; i int := 0;
begin
  perform pg_advisory_xact_lock(4242);
  select id into v_abroad from public.players where active and is_abroad order by turn_order limit 1;
  while (select count(*) from public.turns where status = 'pending') < 6 and i < 12 loop
    i := i + 1; v_next := null;
    select max(t.id) into v_last from public.turns t where t.player_id = v_abroad;
    select count(*) into v_home from public.turns t
      where t.id > coalesce(v_last, 0) and t.status <> 'skipped' and t.player_id is distinct from v_abroad;
    if v_abroad is not null and (v_last is null or v_home >= 2) then
      v_next := v_abroad;
    else
      select p.id into v_next from public.players p
        left join lateral (select max(t.id) m from public.turns t where t.player_id = p.id) x on true
        where p.active and not p.is_abroad
        order by x.m nulls first, p.turn_order limit 1;
      v_next := coalesce(v_next, v_abroad);
    end if;
    exit when v_next is null;
    insert into public.turns (player_id) values (v_next);
  end loop;
end $$;

-- ---------- Funções da app ----------
create function public.upcoming_turns() returns table (id bigint, player_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_member();
  perform private.fill_turns();
  return query select t.id, t.player_id from public.turns t where t.status = 'pending' order by t.id limit 6;
end $$;

create function public.can_open_round() returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := private.need_member(); v_next uuid; v_last timestamptz;
begin
  if exists (select 1 from public.rounds where status <> 'revealed') then return false; end if;
  if private.is_admin() then return true; end if;
  perform private.fill_turns();
  select t.player_id into v_next from public.turns t where t.status = 'pending' order by t.id limit 1;
  select max(opened_at) into v_last from public.rounds;
  return v_next = v_me and (v_last is null or
    date_trunc('week', v_last at time zone 'Europe/Brussels') < date_trunc('week', now() at time zone 'Europe/Brussels'));
end $$;

create function public.open_round() returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_turn public.turns; v_id uuid;
begin
  perform private.need_member();
  perform private.fill_turns();
  if exists (select 1 from public.rounds where status <> 'revealed') then
    raise exception 'Já há uma ronda a decorrer.'; end if;
  if not public.can_open_round() then raise exception 'Ainda não podes abrir a próxima ronda.'; end if;
  select * into v_turn from public.turns where status = 'pending' order by id limit 1;
  if v_turn.id is null then raise exception 'Ainda não há jogadores ativos.'; end if;
  update public.turns set status = 'used' where id = v_turn.id;
  insert into public.rounds (number, narrator_id, turn_id)
    values ((select coalesce(max(number), 0) + 1 from public.rounds), v_turn.player_id, v_turn.id)
    returning id into v_id;
  return v_id;
end $$;

create function public.skip_turn(p_turn bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  update public.turns set status = 'skipped' where id = p_turn and status = 'pending';
  if not found then raise exception 'Essa vez já não está disponível.'; end if;
  delete from public.turns where status = 'pending' and id > p_turn;
  perform private.fill_turns();
end $$;

-- Troca: se o outro jogador já tem uma vez mais à frente, trocam entre si.
create function public.swap_turn(p_turn bigint, p_player uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old uuid; v_other bigint;
begin
  perform private.need_admin();
  if not exists (select 1 from public.players where id = p_player and active) then
    raise exception 'Esse jogador não está ativo.'; end if;
  select player_id into v_old from public.turns where id = p_turn and status = 'pending' for update;
  if v_old is null then raise exception 'Essa vez já não está disponível.'; end if;
  select min(id) into v_other from public.turns where status = 'pending' and player_id = p_player and id > p_turn;
  update public.turns set player_id = p_player where id = p_turn;
  if v_other is not null then update public.turns set player_id = v_old where id = v_other; end if;
end $$;

create function public.save_stories(p_round uuid, p_stories jsonb, p_publish boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := private.need_member(); r public.rounds; s jsonb; v_id uuid; i int := 0; v_lies int := 0; v_pos int[]; v_photo text;
begin
  select * into r from public.rounds where id = p_round for update;
  if r.id is null or r.narrator_id <> v_me then raise exception 'Só o narrador pode escrever esta ronda.'; end if;
  if r.status <> 'writing' then raise exception 'As histórias já foram publicadas.'; end if;
  if jsonb_typeof(p_stories) <> 'array' or jsonb_array_length(p_stories) <> 3 then
    raise exception 'São precisas 3 histórias.'; end if;
  -- Ao publicar, a ordem é baralhada para a posição não denunciar a mentira.
  if p_publish then select array_agg(n order by random()) into v_pos from generate_series(1, 3) n;
  else v_pos := array[1, 2, 3]; end if;
  delete from public.stories where round_id = p_round;
  for s in select * from jsonb_array_elements(p_stories) loop
    i := i + 1;
    v_photo := nullif(s->>'photo_path', '');
    if v_photo is not null and v_photo not like p_round::text || '/%' then raise exception 'Foto inválida.'; end if;
    if p_publish and (trim(coalesce(s->>'title','')) = '' or trim(coalesce(s->>'body','')) = ''
        or trim(coalesce(s->>'place','')) = '' or nullif(s->>'story_date','') is null) then
      raise exception 'Preenche título, história, data e local nas 3 histórias.'; end if;
    insert into public.stories (round_id, position, title, body, story_date, place, photo_path)
      values (p_round, v_pos[i], trim(coalesce(s->>'title','')), trim(coalesce(s->>'body','')),
              nullif(s->>'story_date','')::date, trim(coalesce(s->>'place','')), v_photo)
      returning id into v_id;
    insert into public.story_secrets values (v_id, coalesce((s->>'is_lie')::boolean, false));
    if coalesce((s->>'is_lie')::boolean, false) then v_lies := v_lies + 1; end if;
  end loop;
  if p_publish then
    if v_lies <> 1 then raise exception 'Escolhe exatamente uma história falsa.'; end if;
    update public.rounds set status = 'betting' where id = p_round;
  end if;
end $$;

create function public.place_bet(p_story uuid, p_points int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := private.need_member(); r public.rounds;
begin
  select * into r from public.rounds where id = (select round_id from public.stories where id = p_story) for update;
  if r.id is null or r.status <> 'betting' then raise exception 'As apostas não estão abertas.'; end if;
  if r.narrator_id = v_me then raise exception 'O narrador não aposta.'; end if;
  if p_points is null or p_points not between 1 and 3 then raise exception 'Aposta entre 1 e 3 pontos.'; end if;
  insert into public.bets values (r.id, v_me, p_story, p_points)
    on conflict (round_id, player_id) do update set story_id = excluded.story_id, points = excluded.points;
  if not exists (select 1 from public.players p where p.active and p.id <> r.narrator_id
      and not exists (select 1 from public.bets b where b.round_id = r.id and b.player_id = p.id)) then
    update public.rounds set status = 'revealed', revealed_at = now() where id = r.id;
  end if;
end $$;

-- Diz quem já apostou, nunca em quê.
create function public.who_bet(p_round uuid) returns table (player_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_member();
  return query select b.player_id from public.bets b where b.round_id = p_round;
end $$;

create function public.reveal_round(p_round uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := private.need_member(); r public.rounds;
begin
  select * into r from public.rounds where id = p_round for update;
  if r.id is null or r.status <> 'betting' then raise exception 'Esta ronda não pode ser revelada agora.'; end if;
  if r.narrator_id <> v_me and not private.is_admin() then
    raise exception 'Só o narrador ou o administrador podem revelar.'; end if;
  update public.rounds set status = 'revealed', revealed_at = now() where id = p_round;
end $$;

create function public.delete_round(p_round uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.rounds;
begin
  perform private.need_admin();
  delete from public.rounds where id = p_round returning * into r;
  if r.id is null then raise exception 'Essa ronda já não existe.'; end if;
  -- Só a ronda mais recente devolve a vez ao narrador.
  if not exists (select 1 from public.rounds where number > r.number) then
    update public.turns set status = 'pending' where id = r.turn_id;
  end if;
end $$;

create function public.update_player(p_player uuid, p_name text, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if p_player = private.me() and not p_active then raise exception 'Não podes desativar a tua própria conta.'; end if;
  update public.players set display_name = trim(p_name) where id = p_player;
  update public.players set active = p_active where id = p_player and active <> p_active;
end $$;

create function public.set_reunion(p_date date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  update public.settings set reunion_date = p_date where id = 1;
end $$;

create function public.save_phrase(p_day int, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if trim(coalesce(p_text, '')) = '' then delete from public.phrases where day = p_day;
  else insert into public.phrases values (p_day, trim(p_text))
    on conflict (day) do update set text = excluded.text; end if;
end $$;

create function public.rankings() returns table (player_id uuid, bets bigint, detective numeric, narrated bigint, liar numeric)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_member();
  return query
  with b as (
    select r.id rid, r.narrator_id nid, bt.player_id pid, bt.points pts, ss.is_lie ok
    from public.rounds r join public.bets bt on bt.round_id = r.id
    join public.story_secrets ss on ss.story_id = bt.story_id where r.status = 'revealed')
  select p.id,
    (select count(*) from b where b.pid = p.id),
    (select round(avg(case when b.ok then b.pts else -b.pts end), 2) from b where b.pid = p.id),
    (select count(*) from public.rounds r where r.narrator_id = p.id and r.status = 'revealed'),
    (select round(avg((select count(*) from b where b.rid = r.id and not b.ok)), 2)
       from public.rounds r where r.narrator_id = p.id and r.status = 'revealed')
  from public.players p where p.active;
end $$;

create function public.vote_rarity(p_story uuid, p_rarity int) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := private.need_member();
begin
  if not exists (select 1 from public.stories s join public.rounds r on r.id = s.round_id
      join public.story_secrets x on x.story_id = s.id
      where s.id = p_story and r.status = 'revealed' and not x.is_lie) then
    raise exception 'Esta carta não está no álbum.'; end if;
  insert into public.rarity_votes values (p_story, v_me, p_rarity)
    on conflict (story_id, player_id) do update set rarity = excluded.rarity;
end $$;

-- Acesso diário automático, para o projeto não ficar parado. Não devolve dados.
create function public.ping() returns int language sql stable security definer set search_path = '' as
$$ select 1 from public.settings $$;

-- ---------- Regras de leitura ----------
alter table private.roster enable row level security;
alter table public.players enable row level security;
alter table public.settings enable row level security;
alter table public.phrases enable row level security;
alter table public.turns enable row level security;
alter table public.rounds enable row level security;
alter table public.stories enable row level security;
alter table public.story_secrets enable row level security;
alter table public.bets enable row level security;
alter table public.rarity_votes enable row level security;

create policy ler on public.players for select to authenticated using ((select private.me()) is not null);
create policy ler on public.settings for select to authenticated using ((select private.me()) is not null);
create policy ler on public.phrases for select to authenticated using ((select private.me()) is not null);
create policy ler on public.rounds for select to authenticated using ((select private.me()) is not null);
create policy ler on public.stories for select to authenticated using (
  (select private.me()) is not null and exists (select 1 from public.rounds r where r.id = round_id
    and (r.status <> 'writing' or r.narrator_id = (select private.me()))));
create policy ler on public.story_secrets for select to authenticated using (
  (select private.me()) is not null and exists (select 1 from public.stories s join public.rounds r on r.id = s.round_id
    where s.id = story_id and (r.status = 'revealed' or r.narrator_id = (select private.me()))));
create policy ler on public.bets for select to authenticated using (
  (select private.me()) is not null and (player_id = (select private.me())
    or exists (select 1 from public.rounds r where r.id = round_id and r.status = 'revealed')));
create policy ler on public.rarity_votes for select to authenticated using ((select private.me()) is not null);

revoke all on public.players, public.settings, public.phrases, public.turns, public.rounds, public.stories,
  public.story_secrets, public.bets, public.rarity_votes from anon, authenticated;
grant select on public.players, public.settings, public.phrases, public.rounds, public.stories,
  public.story_secrets, public.bets, public.rarity_votes to authenticated;

revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema private to authenticated;
grant execute on function private.me(), private.is_admin() to authenticated;

revoke all on function public.upcoming_turns(), public.can_open_round(), public.open_round(), public.skip_turn(bigint),
  public.swap_turn(bigint, uuid), public.save_stories(uuid, jsonb, boolean), public.place_bet(uuid, int),
  public.who_bet(uuid), public.reveal_round(uuid), public.delete_round(uuid), public.update_player(uuid, text, boolean),
  public.set_reunion(date), public.save_phrase(int, text), public.rankings(), public.vote_rarity(uuid, int), public.ping()
  from public, anon, authenticated;
grant execute on function public.upcoming_turns(), public.can_open_round(), public.open_round(), public.skip_turn(bigint),
  public.swap_turn(bigint, uuid), public.save_stories(uuid, jsonb, boolean), public.place_bet(uuid, int),
  public.who_bet(uuid), public.reveal_round(uuid), public.delete_round(uuid), public.update_player(uuid, text, boolean),
  public.set_reunion(date), public.save_phrase(int, text), public.rankings(), public.vote_rarity(uuid, int)
  to authenticated;
grant usage on schema public to anon, authenticated;
grant execute on function public.ping() to anon, authenticated;

-- ---------- Fotos (privadas) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('fotos', 'fotos', false, 3145728, array['image/jpeg']);
create policy bluff_fotos_ler on storage.objects for select to authenticated using (
  bucket_id = 'fotos' and exists (select 1 from public.stories s where s.photo_path = name));
create policy bluff_fotos_enviar on storage.objects for insert to authenticated with check (
  bucket_id = 'fotos' and exists (select 1 from public.rounds r where r.id::text = split_part(name, '/', 1)
    and r.status = 'writing' and r.narrator_id = (select private.me())));
