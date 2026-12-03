-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0010 · permisos explícitos
--
-- Los proyectos de Supabase creados desde finales de 2025 ya no dan permisos
-- por defecto sobre las tablas del esquema `public`. Las migraciones del taller
-- daban por hecho que sí, y en un proyecto nuevo ni siquiera `service_role`
-- —la que usan las Edge Functions— puede leer `settings`.
--
-- De paso se cierra el modo «usuario único» del taller: ya no hay app que lea
-- con la anon key, así que `anon` y `authenticated` dejan de poder tocar las
-- tablas. Sin esto, cualquiera con la URL del proyecto podía leer y escribir
-- las finanzas y la agenda de Ethian.
--
-- Lo único que `anon` conserva es `rachel_hoy()`, que llama el keepalive de
-- GitHub Actions para que Supabase no pause el proyecto.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- service_role: todo, ahora y para lo que se cree después
-- ─────────────────────────────────────────────────────────────
grant usage on schema public to service_role;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant all on tables    to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;


-- ─────────────────────────────────────────────────────────────
-- anon y authenticated: nada sobre los datos
-- ─────────────────────────────────────────────────────────────
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;


-- ─────────────────────────────────────────────────────────────
-- El keepalive
--
-- `rachel_hoy()` lee la zona horaria de `settings`. Con `security definer`
-- corre con los permisos de su dueño, así anon puede llamarla sin poder leer
-- la tabla. `search_path` fijo para que nadie la desvíe a otra `settings`.
-- ─────────────────────────────────────────────────────────────
create or replace function rachel_tz() returns text
language sql stable security definer set search_path = public as $$
  select timezone from settings where id;
$$;

create or replace function rachel_hoy() returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone rachel_tz())::date;
$$;

grant execute on function rachel_hoy() to anon;
-- service_role las sigue teniendo por el grant general de arriba.
grant execute on function rachel_tz(), rachel_hoy() to service_role;
