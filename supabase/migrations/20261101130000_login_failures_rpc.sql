-- Lecture et remise à zéro des compteurs d'échecs de connexion par fonctions RPC.
--
-- En production, l'écriture du compteur (RPC register_login_failure) fonctionne, mais la
-- lecture directe de la table (GET) répondait en erreur : la connexion renvoyait donc
-- « LOGIN-COMPTEUR ». Les fonctions RPC évitent cette lecture directe.
--
-- À appliquer sur le projet Supabase de l'application :
--   psql "$DATABASE_URL" -f supabase/migrations/20261101130000_login_failures_rpc.sql

-- Nombre d'échecs de la fenêtre courante (0 si la fenêtre est expirée).
create or replace function public.peek_login_failures(p_key text, p_window_ms bigint)
returns table (out_attempts integer, out_since_ms bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  return query
  select
    case when v_now - c.since_ms < p_window_ms then c.attempts else 0 end,
    case when v_now - c.since_ms < p_window_ms then c.since_ms else v_now end
  from (select 1) as anchor
  left join public.login_attempt_counters as c on c.key = p_key;
  -- Sans ligne, la condition est NULL : le compteur vaut 0.
end;
$$;

-- Remise à zéro après une connexion réussie.
create or replace function public.clear_login_failures(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.login_attempt_counters where key = p_key;
$$;

revoke all on function public.peek_login_failures(text, bigint) from public, anon, authenticated;
revoke all on function public.clear_login_failures(text) from public, anon, authenticated;
grant execute on function public.peek_login_failures(text, bigint) to service_role;
grant execute on function public.clear_login_failures(text) to service_role;

-- Demande à PostgREST de recharger son cache de schéma.
notify pgrst, 'reload schema';
