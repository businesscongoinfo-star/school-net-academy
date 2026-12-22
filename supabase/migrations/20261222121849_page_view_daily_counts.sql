-- Comptage agrégé des vues de pages (sans visiteurs uniques ni données de requête).
-- Appliquer sur le projet Supabase de l'application :
--   psql "$DATABASE_URL" -f supabase/migrations/20261222121849_page_view_daily_counts.sql
-- Les seuls champs conservés sont le jour UTC et son total de vues.

create table if not exists public.page_view_daily_counts (
  day date primary key,
  views bigint not null default 0 check (views >= 0)
);

alter table public.page_view_daily_counts enable row level security;
revoke all on table public.page_view_daily_counts from public, anon, authenticated;
grant select, insert, update on table public.page_view_daily_counts to service_role;

-- Incrément atomique : les fonctions serverless peuvent compter en parallèle.
create or replace function public.record_page_view()
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.page_view_daily_counts (day, views)
  values ((timezone('UTC', now()))::date, 1)
  on conflict (day) do update
    set views = page_view_daily_counts.views + 1;
$$;

-- Renvoie uniquement des totaux de vues par jour, semaine ISO et mois.
-- Les périodes vides sont incluses pour faciliter l'affichage des tendances.
create or replace function public.get_page_view_totals()
returns table (period text, bucket text, views bigint)
language sql
stable
security definer
set search_path = public
as $$
  with today as (
    select (timezone('UTC', now()))::date as day
  ),
  days as (
    select (today.day - series.i)::date as bucket_day
      from today
      cross join generate_series(0, 89) as series(i)
  ),
  weeks as (
    select (date_trunc('week', today.day::timestamp)::date - (7 * series.i)) as bucket_day
      from today
      cross join generate_series(0, 52) as series(i)
  ),
  months as (
    select (date_trunc('month', today.day::timestamp) - make_interval(months => series.i))::date as bucket_day
      from today
      cross join generate_series(0, 35) as series(i)
  )
  select 'day'::text, to_char(days.bucket_day, 'YYYY-MM-DD'), coalesce(sum(counts.views), 0)::bigint
    from days
    left join public.page_view_daily_counts as counts on counts.day = days.bucket_day
   group by days.bucket_day
  union all
  select 'week'::text, to_char(weeks.bucket_day, 'IYYY-"W"IW'), coalesce(sum(counts.views), 0)::bigint
    from weeks
    left join public.page_view_daily_counts as counts
      on date_trunc('week', counts.day::timestamp)::date = weeks.bucket_day
   group by weeks.bucket_day
  union all
  select 'month'::text, to_char(months.bucket_day, 'YYYY-MM'), coalesce(sum(counts.views), 0)::bigint
    from months
    left join public.page_view_daily_counts as counts
      on date_trunc('month', counts.day::timestamp)::date = months.bucket_day
   group by months.bucket_day
  order by 1, 2 desc;
$$;

revoke all on function public.record_page_view() from public, anon, authenticated;
revoke all on function public.get_page_view_totals() from public, anon, authenticated;
grant execute on function public.record_page_view() to service_role;
grant execute on function public.get_page_view_totals() to service_role;
