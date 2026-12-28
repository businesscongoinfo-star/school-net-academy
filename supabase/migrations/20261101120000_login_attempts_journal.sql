-- Compteurs d'échecs de connexion et journal de connexion, hors de l'instantané.
--
-- Avant : chaque échec de connexion et chaque connexion réussie modifiaient la base
-- locale, donc déclenchaient la publication d'une copie complète de l'application.
-- Les connexions se mettaient alors en file derrière ces publications (503 le soir).
-- Ces données changent à chaque connexion : elles vivent désormais dans des tables
-- dédiées, écrites indépendamment de l'instantané.
--
-- À appliquer sur le projet Supabase de l'application :
--   psql "$DATABASE_URL" -f supabase/migrations/20261101120000_login_attempts_journal.sql
-- ou via l'éditeur SQL du tableau de bord.
-- Sans cette migration, l'application refuse les connexions (compteur partagé indisponible).

-- Compteur d'échecs par clé hachée (jamais d'adresse e-mail en clair).
create table if not exists public.login_attempt_counters (
  key text primary key,
  attempts integer not null default 0 check (attempts >= 0),
  since_ms bigint not null default 0
);

create index if not exists login_attempt_counters_since_idx
  on public.login_attempt_counters (since_ms);

-- Journal de connexion (succès, échec, étape 2FA) affiché dans les paramètres.
create table if not exists public.login_journal (
  id text primary key,
  user_id text,
  email text,
  method text,
  ip text,
  user_agent text,
  status text not null,
  created_at timestamptz not null default now()
);

create index if not exists login_journal_user_idx
  on public.login_journal (user_id, created_at desc);

alter table public.login_attempt_counters enable row level security;
alter table public.login_journal enable row level security;

revoke all on table public.login_attempt_counters from public, anon, authenticated;
revoke all on table public.login_journal from public, anon, authenticated;
grant select, insert, update, delete on table public.login_attempt_counters to service_role;
grant select, insert, update, delete on table public.login_journal to service_role;

-- Incrément atomique : fenêtre glissante fixe, remise à zéro après expiration.
-- Renvoie le nombre d'échecs de la fenêtre courante et le début de cette fenêtre.
create or replace function public.register_login_failure(p_key text, p_window_ms bigint)
returns table (out_attempts integer, out_since_ms bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  -- Nettoyage opportuniste des compteurs expirés depuis plus de 24 h.
  delete from public.login_attempt_counters where since_ms < v_now - 86400000;

  return query
  insert into public.login_attempt_counters as c (key, attempts, since_ms)
  values (p_key, 1, v_now)
  on conflict (key) do update set
    attempts = case when v_now - c.since_ms < p_window_ms then c.attempts + 1 else 1 end,
    since_ms = case when v_now - c.since_ms < p_window_ms then c.since_ms else v_now end
  returning c.attempts, c.since_ms;
end;
$$;

revoke all on function public.register_login_failure(text, bigint) from public, anon, authenticated;
grant execute on function public.register_login_failure(text, bigint) to service_role;
