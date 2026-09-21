-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0007_eventos.sql
--
-- Hasta ahora Rachel solo sabía de trabajo: cosas que consumen tiempo y que
-- hay que repartir en huecos. No tenía dónde guardar lo que simplemente
-- OCURRE en una fecha —el cumpleaños de su mamá, la cita del odontólogo, el
-- pago del arriendo—. Efecto observado: esas cosas acababan registradas como
-- tareas de 60 minutos, ensuciando el cálculo de "¿me alcanza el tiempo?",
-- que es justo lo único que este proyecto promete hacer bien.
--
-- POR QUÉ `fecha date` Y NO `timestamptz`
--
-- La convención de 0001 dice: todo INSTANTE va en timestamptz y se convierte
-- solo al presentar. Se respeta — porque un cumpleaños no es un instante.
-- «El 24 de diciembre» es una fecha civil: sigue siendo el 24 aunque Ethian
-- esté en Bogotá, en Madrid o en un avión. Guardarlo como instante obligaría
-- a elegir una hora ficticia (¿las 00:00 de qué zona?) y a que la repetición
-- anual se calculara sumando 365 o 366 días en vez de cambiar un número.
--
-- Es exactamente la elección que ya hizo `fixed_blocks`, que guarda
-- `hora_inicio time` y no un instante: el instante se DERIVA al leer, con
-- `(fecha + hora_inicio) at time zone rachel_tz()`. Esto no introduce un
-- criterio nuevo, aplica el que ya había.
--
-- REGLA DEL 29, 30 Y 31
--
-- Un evento mensual el día 31 no existe en abril; uno anual el 29 de febrero
-- no existe en 2027. La regla es ANCLAR AL ÚLTIMO DÍA DEL MES, nunca saltar.
-- Motivo: quien escribe «el 31» está diciendo «a fin de mes» —es un pago—, y
-- en un sistema de recordatorios el fallo caro es el silencio: saltarse
-- febrero significa no avisar de algo que sí vence. Adelantar un día se
-- perdona; no avisar, no. La regla vive en UN solo sitio, la función
-- `rachel_ocurre()`, y su gemelo probado en _shared/events.ts.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- events · lo que ocurre en una fecha
-- ─────────────────────────────────────────────────────────────
create table if not exists events (
  id           uuid        primary key default gen_random_uuid(),
  context_id   uuid        references contexts(id) on delete set null,
  titulo       text        not null,
  descripcion  text,
  tipo         text        not null default 'compromiso'
                 check (tipo in ('cumpleanos', 'aniversario', 'cita',
                                 'reunion', 'pago', 'compromiso')),

  -- Fecha civil. Si `repetir` no es 'no', es la PRIMERA ocurrencia: nunca se
  -- avisa de algo antes de la fecha en que Ethian dijo que empieza.
  fecha        date        not null,

  -- Null = evento de todo el día: avisa pero no consume tiempo.
  hora_inicio  time,
  duracion_min int         check (duracion_min is null
                                  or duracion_min between 5 and 1440),

  repetir      text        not null default 'no'
                 check (repetir in ('no', 'mensual', 'anual')),
  estado       text        not null default 'activo'
                 check (estado in ('activo', 'archivado')),

  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),

  -- Las dos columnas van juntas o no van. Así "¿este evento bloquea tiempo?"
  -- es UNA sola pregunta (`hora_inicio is not null`) y no dos que puedan
  -- contradecirse. Si el modelo dice la hora y no la duración, el saneamiento
  -- de tools.ts pone 60 minutos antes de llegar aquí.
  constraint events_hora_y_duracion
    check ((hora_inicio is null) = (duracion_min is null))
);

comment on column events.hora_inicio is
  'Null = todo el día: avisa pero no ocupa tiempo. Con hora, bloquea el hueco '
  'igual que una clase y el planificador no puede pisarlo.';

comment on column events.repetir is
  'no | mensual | anual. Semanal NO: para eso están los fixed_blocks. '
  'Día 29/30/31 en un mes corto: se ancla al último día del mes.';

-- Los que no se repiten se filtran por fecha; los que se repiten son cuatro
-- filas. Un único índice parcial basta: esta tabla vive en decenas de filas y
-- cualquier plan que no sea un seq scan sería fingir una escala que no existe.
create index if not exists events_proximos_idx
  on events (fecha) where estado = 'activo';

create index if not exists events_context_idx on events (context_id);


-- ─────────────────────────────────────────────────────────────
-- reminders · una columna más y tres tipos más
-- ─────────────────────────────────────────────────────────────
alter table reminders
  add column if not exists event_id uuid references events(id) on delete cascade;

-- Se busca por definición y no por nombre. El CHECK de 0001 va inline en la
-- columna, así que Postgres le puso el nombre: si alguna vez difiere,
-- `drop constraint if exists` no haría nada, la migración diría que fue bien y
-- el primer aviso de una fecha fallaría al insertarse. Un fallo en silencio.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'reminders'::regclass
       and contype  = 'c'
       and pg_get_constraintdef(oid) like '%resumen_diario%'
  loop
    execute format('alter table reminders drop constraint %I', c);
  end loop;
end;
$$;

alter table reminders add constraint reminders_tipo_check
  check (tipo in ('resumen_diario', 'bloque', 'deadline_24h', 'deadline_2h',
                  'sobrecarga', 'evento_7d', 'evento_1d', 'evento_30min'));

-- ⚠ Este índice SÍ filtra por estado, y los dos de 0001 no. No es un descuido:
-- una fecha límite ocurre una vez, y (task_id, 'deadline_24h') no se repite
-- nunca. Un cumpleaños vuelve cada año, así que (event_id, 'evento_7d') se
-- reutiliza en cada ocurrencia. Sin el filtro, el aviso ENVIADO del año pasado
-- seguiría ocupando el par y el insert del año siguiente reventaría con
-- "duplicate key" — y Rachel se callaría el cumpleaños para siempre.
--
-- El invariante que de verdad hace falta es "no hay dos avisos PENDIENTES
-- iguales del mismo evento", que es lo que este índice garantiza. Los enviados
-- son historial y dejan de estorbar en cuanto salen de 'pendiente'.
create unique index if not exists reminders_unico_por_evento
  on reminders (event_id, tipo)
  where event_id is not null and estado = 'pendiente';

create index if not exists reminders_event_idx
  on reminders (event_id) where event_id is not null;


-- ═══════════════════════════════════════════════════════════════
-- Triggers
-- ═══════════════════════════════════════════════════════════════

drop trigger if exists events_updated_at on events;
create trigger events_updated_at
  before update on events
  for each row execute function set_updated_at();


-- Mismo criterio que tasks_limpiar_al_completar (0004): archivar algo por
-- cualquiera de las cuatro vías —voz, Telegram, web, SQL a mano— tiene que
-- callar sus avisos. Avisar de una cita cancelada es peor que no avisar.
create or replace function events_limpiar_al_archivar() returns trigger
language plpgsql as $$
begin
  if new.estado = 'archivado' and old.estado <> 'archivado' then
    delete from reminders
     where event_id = new.id
       and estado   = 'pendiente';
  end if;
  return new;
end;
$$;

-- AFTER, no BEFORE: modifica otra tabla, no la fila que se está guardando.
drop trigger if exists events_limpiar on events;
create trigger events_limpiar
  after update of estado on events
  for each row execute function events_limpiar_al_archivar();


-- ═══════════════════════════════════════════════════════════════
-- rachel_ocurre · la regla de repetición, en un solo sitio
--
-- Gemelo de `ocurreEn()` en _shared/events.ts. Existen los dos porque
-- Postgres no puede llamar a TypeScript y el dashboard no puede llamar a una
-- Edge Function para pintar una lista. Son doce líneas cada uno, y
-- events_test.ts fija la regla por escrito para que no se separen.
--
-- `dia >= fecha` en el primer AND: una repetición nunca ocurre antes de la
-- fecha que Ethian dio. Si dice "todos los meses desde noviembre", septiembre
-- no cuenta.
-- ═══════════════════════════════════════════════════════════════
create or replace function rachel_ocurre(fecha date, repetir text, dia date)
returns boolean language sql immutable as $$
  select dia >= fecha and case repetir
    when 'no' then dia = fecha

    when 'anual' then
         extract(month from dia) = extract(month from fecha)
     and extract(day   from dia) = least(
           extract(day from fecha),
           extract(day from (date_trunc('month', dia::timestamp)
                             + interval '1 month - 1 day')))

    when 'mensual' then
         extract(day from dia) = least(
           extract(day from fecha),
           extract(day from (date_trunc('month', dia::timestamp)
                             + interval '1 month - 1 day')))

    else false
  end;
$$;


-- ═══════════════════════════════════════════════════════════════
-- Vistas
-- ═══════════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────────────────────
-- v_agenda_horizonte · ahora también las fechas
--
-- Se repite la definición completa, igual que hizo 0005: un CREATE OR REPLACE
-- VIEW no puede añadir solo una rama de la unión. Las once columnas y su orden
-- NO cambian, que es la condición para poder reemplazarla sin tumbar
-- v_agenda_hoy, que cuelga de ella.
-- ─────────────────────────────────────────────────────────────
create or replace view v_agenda_horizonte
with (security_invoker = true) as
with cfg as (
  select rachel_tz() as z, rachel_hoy() as hoy
),
dias as (
  select gs::date as dia, cfg.z, cfg.hoy
  from cfg, generate_series(cfg.hoy, cfg.hoy + 13, interval '1 day') gs
)
-- Clases y turnos, proyectados sobre cada día del horizonte
select
  d.dia,
  'fijo'::text                                   as origen,
  fb.id                                          as ref_id,
  null::uuid                                     as task_id,
  fb.titulo,
  c.nombre                                       as contexto,
  c.color,
  ((d.dia + fb.hora_inicio) at time zone d.z)    as inicio,
  ((d.dia + fb.hora_fin)    at time zone d.z)    as fin,
  'confirmado'::text                             as estado,
  round(extract(epoch from (fb.hora_fin - fb.hora_inicio)) / 60.0)::int as minutos
from dias d
join fixed_blocks fb on fb.dia_semana    = extract(dow from d.dia)::smallint
                    and fb.valido_desde <= d.dia
                    and (fb.valido_hasta is null or fb.valido_hasta >= d.dia)
join contexts c      on c.id = fb.context_id and c.activo

union all

-- Bloques de trabajo que Rachel colocó
select
  (sb.inicio at time zone cfg.z)::date,
  'tarea'::text,
  sb.id,
  t.id,
  t.titulo,
  coalesce(c.nombre, 'Sin contexto'),
  coalesce(c.color, '#8B8FA8'),
  sb.inicio,
  sb.fin,
  sb.estado,
  round(extract(epoch from (sb.fin - sb.inicio)) / 60.0)::int
from scheduled_blocks sb
join tasks t          on t.id = sb.task_id
left join contexts c  on c.id = t.context_id
cross join cfg
where sb.estado in ('sugerido', 'confirmado', 'cumplido')
  and (sb.inicio at time zone cfg.z)::date between cfg.hoy and cfg.hoy + 13

union all

-- Fechas y compromisos, proyectados sobre cada día del horizonte.
-- Los de todo el día salen con minutos = 0 y fin = inicio: aparecen en la
-- lista pero no suman horas a nada. `estado` se fija en 'confirmado' porque
-- un evento no se propone ni se acepta, simplemente es.
select
  d.dia,
  'evento'::text,
  e.id,
  null::uuid,
  e.titulo,
  coalesce(c.nombre, 'Fechas'),
  coalesce(c.color, '#F59E0B'),
  ((d.dia + coalesce(e.hora_inicio, time '00:00')) at time zone d.z),
  ((d.dia + coalesce(e.hora_inicio, time '00:00')) at time zone d.z)
    + make_interval(mins => coalesce(e.duracion_min, 0)),
  'confirmado'::text,
  coalesce(e.duracion_min, 0)
from dias d
join events e        on e.estado = 'activo'
                    and rachel_ocurre(e.fecha, e.repetir, d.dia)
left join contexts c on c.id = e.context_id;


-- ─────────────────────────────────────────────────────────────
-- v_carga_semanal · un compromiso con hora pesa como una clase
--
-- Los eventos con hora van al bucket `horas_fijas`, NO a `horas_agendadas`.
-- El motivo está en la propia definición de `sobrecargado`: `horas_agendadas`
-- se compara contra `horas_max_por_dia`, que es el tope de TRABAJO AUTÓNOMO
-- que Rachel puede colocar. Una cita médica no es estudio y no debe gastar esa
-- cuota — es un turno más, como una clase. Contarla ahí dejaría a Ethian con
-- una hora de estudio el día que va al odontólogo, con su tope real de tres.
--
-- Los de todo el día no entran: avisan, pero no ocupan tiempo.
--
-- Se repite la definición completa porque hay un CTE nuevo en medio.
-- ─────────────────────────────────────────────────────────────
create or replace view v_carga_semanal
with (security_invoker = true) as
with cfg as (
  select
    timezone                                as z,
    (now() at time zone timezone)::date     as hoy,
    hora_despertar,
    hora_dormir,
    horas_max_por_dia,
    extract(epoch from (hora_dormir - hora_despertar)) / 3600.0 as horas_despierto
  from settings where id
),
dias as (
  select gs::date as dia, cfg.*
  from cfg, generate_series(cfg.hoy, cfg.hoy + 6, interval '1 day') gs
),
fijas as (
  select
    d.dia,
    coalesce(sum(extract(epoch from (fb.hora_fin - fb.hora_inicio)) / 3600.0), 0) as horas
  from dias d
  left join fixed_blocks fb
         on fb.dia_semana   = extract(dow from d.dia)::smallint
        and fb.valido_desde <= d.dia
        and (fb.valido_hasta is null or fb.valido_hasta >= d.dia)
        and exists (select 1 from contexts c
                    where c.id = fb.context_id and c.activo)
  group by d.dia
),
eventos as (
  select
    d.dia,
    coalesce(sum(e.duracion_min) / 60.0, 0) as horas
  from dias d
  left join events e
         on e.estado      = 'activo'
        and e.hora_inicio is not null          -- los de todo el día no ocupan
        and rachel_ocurre(e.fecha, e.repetir, d.dia)
  group by d.dia
),
agendadas as (
  select
    d.dia,
    coalesce(sum(extract(epoch from (sb.fin - sb.inicio)) / 3600.0), 0) as horas
  from dias d
  left join scheduled_blocks sb
         on (sb.inicio at time zone d.z)::date = d.dia
        and sb.estado in ('sugerido', 'confirmado')
  group by d.dia
)
select
  d.dia,
  to_char(d.dia, 'Dy')                                    as dia_corto,
  (d.dia = d.hoy)                                         as es_hoy,
  round(d.horas_despierto::numeric, 1)                    as horas_despierto,
  round((f.horas + ev.horas)::numeric, 1)                 as horas_fijas,
  round(a.horas::numeric, 1)                              as horas_agendadas,
  round((f.horas + ev.horas + a.horas)::numeric, 1)       as horas_comprometidas,
  round(greatest(0, d.horas_despierto - f.horas - ev.horas - a.horas)::numeric, 1)
                                                          as horas_libres,
  d.horas_max_por_dia,
  -- Sobrecarga: o el trabajo agendado supera el tope diario que
  -- Ethian se fijó, o simplemente no cabe en las horas despierto.
  (a.horas > d.horas_max_por_dia
   or (f.horas + ev.horas + a.horas) > d.horas_despierto) as sobrecargado
from dias d
join fijas     f  on f.dia  = d.dia
join eventos   ev on ev.dia = d.dia
join agendadas a  on a.dia  = d.dia
order by d.dia;


-- ═══════════════════════════════════════════════════════════════
-- Row Level Security · modo usuario único (ver la nota de 0001)
-- ═══════════════════════════════════════════════════════════════
do $$
begin
  execute 'alter table events enable row level security';
  execute 'drop policy if exists acceso_usuario_unico on events';
  execute 'create policy acceso_usuario_unico on events
             for all to anon, authenticated
             using (true) with check (true)';
end;
$$;


-- ═══════════════════════════════════════════════════════════════
-- Permisos
-- ═══════════════════════════════════════════════════════════════
grant select, insert, update, delete on events to anon, authenticated;
grant select on v_agenda_horizonte, v_carga_semanal to anon, authenticated;
grant execute on function rachel_ocurre(date, text, date) to anon, authenticated;


-- ═══════════════════════════════════════════════════════════════
-- Realtime
--
-- Sin esto, crear una fecha por Telegram no refresca el dashboard abierto en
-- el portátil. El bloque tolera que la tabla ya esté publicada y que la
-- publicación no exista (base local sin realtime).
-- ═══════════════════════════════════════════════════════════════
do $$
begin
  alter publication supabase_realtime add table events;
exception
  when duplicate_object or undefined_object then null;
end;
$$;
