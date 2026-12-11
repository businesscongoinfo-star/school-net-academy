-- Verrou d'écriture inter-instances pour la persistance par instantané.
--
-- Sans ce verrou, deux fonctions serverless peuvent publier une copie complète
-- de la base en même temps : la seconde écrase la première, et un compte
-- fraîchement créé (ou une inscription) disparaît — « identifiants incorrects »
-- au bout de quelques minutes.
--
-- À appliquer sur le projet Supabase utilisé par l'application :
--   psql "$DATABASE_URL" -f supabase/migrations/20261211000001_app_write_lease.sql
-- ou via l'éditeur SQL du tableau de bord. L'application fonctionne sans (elle
-- retombe alors sur le contrôle de version), mais la sécurité est moindre.

create table if not exists app_locks (
  id text primary key,
  holder text not null,
  expires_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table app_locks enable row level security;

create or replace function claim_lock(p_id text, p_holder text, p_ttl_ms integer default 120000)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  ok boolean := false;
begin
  insert into app_locks as l (id, holder, expires_at, updated_at)
  values (p_id, p_holder, now() + make_interval(secs => greatest(p_ttl_ms, 1000) / 1000.0), now())
  on conflict (id) do update
     set holder = excluded.holder,
         expires_at = excluded.expires_at,
         updated_at = now()
   where l.expires_at <= now() or l.holder = excluded.holder
  returning true into ok;
  return coalesce(ok, false);
end;
$$;

create or replace function release_lock(p_id text, p_holder text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update app_locks
     set expires_at = now() - interval '5 seconds',
         updated_at = now()
   where id = p_id and holder = p_holder;
  return true;
end;
$$;

revoke all on function claim_lock(text, text, integer) from public, anon, authenticated;
revoke all on function release_lock(text, text) from public, anon, authenticated;
grant execute on function claim_lock(text, text, integer) to service_role;
grant execute on function release_lock(text, text) to service_role;
grant all on table app_locks to service_role;
