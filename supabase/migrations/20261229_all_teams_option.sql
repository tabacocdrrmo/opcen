-- Allow employees.team = 'All' ("All Teams" option in Admin > Assign Team).
--
-- Meaning: the employee belongs to all three response teams for SITREP form
-- dropdowns. The sitrep-data Edge Function ("roster" action) includes active
-- employees with team = 'All' in teams.Alpha, teams.Bravo, teams.Charlie AND
-- all (for each role in sitrep_roles). Unassigned remains team = NULL and is
-- still only offered on SITREP when no team checkbox is ticked.

alter table public.employees drop constraint if exists employees_team_check;
alter table public.employees add constraint employees_team_check
  check (team is null or team in ('Alpha', 'Bravo', 'Charlie', 'All'));
