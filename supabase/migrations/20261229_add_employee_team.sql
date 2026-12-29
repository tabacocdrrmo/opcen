-- Employee team assignment (Alpha / Bravo / Charlie) and SITREP dropdown roles.
--
-- Adds two admin-managed fields to employees:
--   * team        : which response team the employee belongs to (NULL = Unassigned).
--   * sitrep_roles: which SITREP form dropdowns they appear in ('sic', 'operator',
--                   'driver', 'responder'). Multi-role is allowed; PCR By follows
--                   the responder list in the SITREP form.
--
-- Safe to apply while the current portal/SITREP builds are live: no existing
-- query references these columns. Seeds initial values from the SITREP TEAMS
-- roster, leaving shared/multi-team people unassigned so an admin can place them
-- via bulk assign in Admin > Employee Management.
--
-- Re-runnable. Non-admins (including employees editing their own profile) cannot
-- change team or sitrep_roles; admin sessions and service-role functions can.

alter table public.employees
  add column if not exists team text,
  add column if not exists sitrep_roles text[] not null default '{}'::text[];

alter table public.employees drop constraint if exists employees_team_check;
alter table public.employees add constraint employees_team_check
  check (team is null or team in ('Alpha', 'Bravo', 'Charlie'));

alter table public.employees drop constraint if exists employees_sitrep_roles_check;
alter table public.employees add constraint employees_sitrep_roles_check
  check (sitrep_roles <@ array['sic', 'operator', 'driver', 'responder']::text[]);

-- Guard team fields against self-assignment (employees_update RLS lets an
-- employee update their own row). Trigger is SECURITY DEFINER so is_admin()
-- (executable by the function owner) works regardless of caller grants.
create or replace function public.protect_employee_team_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Edge functions using the service role key.
  if auth.role() = 'service_role' then
    return new;
  end if;
  -- Direct SQL sessions (Supabase SQL editor / CLI) without a user JWT.
  if session_user in ('postgres', 'supabase_admin') and auth.uid() is null then
    return new;
  end if;
  -- Signed-in admin users through the portal.
  if public.is_admin() then
    return new;
  end if;
  new.team := old.team;
  new.sitrep_roles := old.sitrep_roles;
  return new;
end;
$$;

revoke all on function public.protect_employee_team_assignment() from public;

drop trigger if exists trg_protect_employee_team_assignment on public.employees;
create trigger trg_protect_employee_team_assignment
  before update on public.employees
  for each row execute function public.protect_employee_team_assignment();

-- Seed from the current SITREP TEAMS roster. Names match on first name token and
-- last surname token (ignoring punctuation, middle initial and Jr./II suffixes);
-- each roster name resolves to exactly one employee row. Single-team members get
-- that team; members listed under multiple teams keep team = NULL and receive
-- their combined roles. Skips rows that already have team or sitrep_roles set so
-- re-running never overwrites admin changes made in the UI.
do $$
begin
  with roster_seed(team, role, full_name) as (
    values
    ('Alpha', 'sic', 'Ramon D. Rodriguez'),
    ('Alpha', 'operator', 'Luis C. Borlagdan'),
    ('Alpha', 'operator', 'Vicente B. Carale Jr.'),
    ('Alpha', 'driver', 'Al C. Asis'),
    ('Alpha', 'driver', 'Marlon B. Belda'),
    ('Alpha', 'driver', 'Ramon D. Rodriguez'),
    ('Alpha', 'driver', 'Eugenio S. Cao Jr.'),
    ('Alpha', 'driver', 'Gelacio M. Molato Jr.'),
    ('Alpha', 'driver', 'Warren B. Henson'),
    ('Alpha', 'driver', 'Antonio B. Buison Jr.'),
    ('Alpha', 'driver', 'Ronald Andrew B. Gonzales'),
    ('Alpha', 'responder', 'Wynel B. De Mesa'),
    ('Alpha', 'responder', 'Vicente B. Carale Jr.'),
    ('Alpha', 'responder', 'Jaime V. Buensoceso'),
    ('Alpha', 'responder', 'Ferdinand P. San Juan'),
    ('Alpha', 'responder', 'Roberto S. Villegas'),
    ('Alpha', 'responder', 'Shay Marie Luz R. Benavides'),
    ('Alpha', 'responder', 'Rowena B. Buenconsejo'),
    ('Alpha', 'responder', 'Maria Carmela B. Bien'),
    ('Alpha', 'responder', 'Romyna B. Bongat'),
    ('Alpha', 'responder', 'Claire B. Bobier'),
    ('Alpha', 'responder', 'Julius T. Bariso'),
    ('Alpha', 'responder', 'Joseph B. Riosa'),
    ('Bravo', 'sic', 'Ambrocio V. Piolino'),
    ('Bravo', 'operator', 'Domingo C. Bron Jr.'),
    ('Bravo', 'operator', 'Imelda B. Castillo'),
    ('Bravo', 'driver', 'Ariel C. Bola' || chr(241) || 'os'),
    ('Bravo', 'driver', 'Ambrocio V. Piolino'),
    ('Bravo', 'driver', 'Christopher Jeorge B. Lacerna'),
    ('Bravo', 'driver', 'Reynaldo B. Belgica Jr.'),
    ('Bravo', 'driver', 'Jaime B. Benosa II Jr.'),
    ('Bravo', 'driver', 'Segundo B. Ballon Jr.'),
    ('Bravo', 'driver', 'Gelacio M. Molato Jr.'),
    ('Bravo', 'driver', 'Ronald Andrew B. Gonzales'),
    ('Bravo', 'responder', 'Jonel B. Bocalbos'),
    ('Bravo', 'responder', 'Romulo P. Bolilan Jr.'),
    ('Bravo', 'responder', 'Adrian C. Callao'),
    ('Bravo', 'responder', 'Arnel C. Camata'),
    ('Bravo', 'responder', 'Francis R. Ta' || chr(241) || 'ang'),
    ('Bravo', 'responder', 'Levi Martin B. Madrid'),
    ('Bravo', 'responder', 'Joan B. Sayago'),
    ('Bravo', 'responder', 'Rowena B. Buenconsejo'),
    ('Bravo', 'responder', 'Maria Carmela B. Bien'),
    ('Bravo', 'responder', 'Romyna B. Bongat'),
    ('Bravo', 'responder', 'Claire B. Bobier'),
    ('Bravo', 'responder', 'Julius T. Bariso'),
    ('Bravo', 'responder', 'Joseph B. Riosa'),
    ('Charlie', 'sic', 'Romar B. Bombon'),
    ('Charlie', 'operator', 'Dennis R. Flores'),
    ('Charlie', 'operator', 'Imelda B. Castillo'),
    ('Charlie', 'driver', 'Jonel A. Buendia'),
    ('Charlie', 'driver', 'Romar B. Bombon'),
    ('Charlie', 'driver', 'Angelo B. Baraero'),
    ('Charlie', 'driver', 'Jomar B. Belo'),
    ('Charlie', 'driver', 'Jophen B. Bragais'),
    ('Charlie', 'driver', 'Pablito M. Amortizado Jr.'),
    ('Charlie', 'driver', 'Gelacio M. Molato Jr.'),
    ('Charlie', 'driver', 'Ronald Andrew B. Gonzales'),
    ('Charlie', 'responder', 'Herman B. Bonaobra'),
    ('Charlie', 'responder', 'Ero B. Obreros'),
    ('Charlie', 'responder', 'Noah M. Altavano'),
    ('Charlie', 'responder', 'Pedro G. Boringot I'),
    ('Charlie', 'responder', 'Janine Eve Q. Base'),
    ('Charlie', 'responder', 'Salvacion Amor B. Campit'),
    ('Charlie', 'responder', 'Rowena B. Buenconsejo'),
    ('Charlie', 'responder', 'Maria Carmela B. Bien'),
    ('Charlie', 'responder', 'Romyna B. Bongat'),
    ('Charlie', 'responder', 'Claire B. Bobier'),
    ('Charlie', 'responder', 'Julius T. Bariso'),
    ('Charlie', 'responder', 'Joseph B. Riosa')
  ),
  norm as (
    select
      e.id,
      s.team as seed_team,
      s.role as seed_role,
      split_part(trim(regexp_replace(lower(translate(coalesce(s.full_name, ''), chr(241), 'n')), '[^a-z]+', ' ', 'g')), ' ', 1) as s_first,
      regexp_replace(
        regexp_replace(trim(regexp_replace(lower(translate(coalesce(s.full_name, ''), chr(241), 'n')), '[^a-z]+', ' ', 'g')), '(( +)(jr|sr|i|ii|iii|iv|v))+$', '', 'g'),
        '^.* ', '', 'g'
      ) as s_last,
      split_part(trim(regexp_replace(lower(translate(coalesce(e.first_name, ''), chr(241), 'n')), '[^a-z]+', ' ', 'g')), ' ', 1) as e_first,
      regexp_replace(
        regexp_replace(trim(regexp_replace(lower(translate(coalesce(e.last_name, ''), chr(241), 'n')), '[^a-z]+', ' ', 'g')), '(( +)(jr|sr|i|ii|iii|iv|v))+$', '', 'g'),
        '^.* ', '', 'g'
      ) as e_last
    from public.employees e
    cross join roster_seed s
  ),
  matched as (
    select id, seed_team, seed_role from norm
    where e_first = s_first and e_last = s_last
  ),
  agg as (
    select
      id,
      array_agg(distinct seed_role) as roles,
      case when count(distinct seed_team) = 1 then min(seed_team) else null end as single_team
    from matched
    group by id
  )
  update public.employees e
  set team = agg.single_team,
      sitrep_roles = agg.roles
  from agg
  where e.id = agg.id
    and e.team is null
    and e.sitrep_roles = '{}'::text[];
end;
$$;
