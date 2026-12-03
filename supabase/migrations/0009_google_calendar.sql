-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0009 · Google Calendar como fuente de verdad
--
-- Diseño: docs/superpowers/specs/2026-12-01-google-calendar-design.md
--
-- Google Calendar manda sobre todo lo que tiene fecha y hora. Rachel guarda
-- una COPIA (espejo) de la ventana [hoy−1, hoy+60], refrescada cada 15 min por
-- la Edge Function `gcal-sync`, y las vistas leen de esa copia en lugar de
-- `fixed_blocks` y `events`.
--
-- `fixed_blocks` y `events` NO se borran: dejan de leerse. Lo que tengan queda
-- como historia.
--
-- Seguridad: a diferencia de las tablas del taller, las tres tablas nuevas
-- NO tienen política para `anon`. Ya no hay app que lea con la anon key, y el
-- calendario de Ethian no debe poder leerlo cualquiera que tenga la URL del
-- proyecto. Las Edge Functions usan la service_role, que salta RLS.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- gcal_ocurrencias · una fila por ocurrencia ya expandida
-- ─────────────────────────────────────────────────────────────
create table if not exists gcal_ocurrencias (
  id                uuid        primary key default gen_random_uuid(),
  calendar_id       text        not null,
  event_id          text        not null,   -- id de la OCURRENCIA en Google
  serie_id          text,                   -- recurringEventId, si es de una serie
  titulo            text        not null,
  descripcion       text,
  inicio            timestamptz not null,
  fin               timestamptz not null,
  todo_el_dia       boolean     not null default false,
  ocupa             boolean     not null default true,
  creado_por_rachel boolean     not null default false,
  actualizado       timestamptz not null default now(),

  constraint gcal_ocurrencias_unica  unique (calendar_id, event_id),
  constraint gcal_ocurrencias_orden  check (fin >= inicio)
);

create index if not exists gcal_ocurrencias_inicio_idx on gcal_ocurrencias (inicio);
create index if not exists gcal_ocurrencias_serie_idx
  on gcal_ocurrencias (calendar_id, serie_id) where serie_id is not null;

comment on column gcal_ocurrencias.ocupa is
  'false si el evento es de todo el día o en Google está como «disponible». '
  'Solo lo que ocupa cuenta para el planificador y la carga.';


-- ─────────────────────────────────────────────────────────────
-- gcal_estado · salud de la sincronización (fila única)
-- ─────────────────────────────────────────────────────────────
create table if not exists gcal_estado (
  id             boolean     primary key default true,
  ultima_sync_ok timestamptz,
  error          text,
  aviso_enviado  boolean     not null default false,

  constraint gcal_estado_fila_unica check (id)
);

insert into gcal_estado (id) values (true) on conflict (id) do nothing;


-- ─────────────────────────────────────────────────────────────
-- gcal_propuestas · lo que espera un «sí» de Ethian por Telegram
-- ─────────────────────────────────────────────────────────────
create table if not exists gcal_propuestas (
  id      uuid        primary key default gen_random_uuid(),
  accion  text        not null check (accion in ('cerrar', 'borrar')),
  payload jsonb       not null,
  estado  text        not null default 'pendiente'
            check (estado in ('pendiente', 'aplicada', 'descartada', 'fallida')),
  creada  timestamptz not null default now()
);


-- ═══════════════════════════════════════════════════════════════
-- Reemplazo atómico del espejo
--
-- `gcal-sync` relee la ventana completa y la reemplaza. Hacerlo en una sola
-- función garantiza que nadie lea la ventana vacía entre el borrado y la
-- inserción: la función entera es una transacción.
-- ═══════════════════════════════════════════════════════════════

create or replace function gcal_insertar(p_filas jsonb) returns int
language sql as $$
  with nuevas as (
    insert into gcal_ocurrencias (calendar_id, event_id, serie_id, titulo, descripcion,
                                  inicio, fin, todo_el_dia, ocupa, creado_por_rachel)
    select f.calendar_id, f.event_id, f.serie_id, f.titulo, f.descripcion,
           f.inicio, f.fin, f.todo_el_dia, f.ocupa, f.creado_por_rachel
    from jsonb_to_recordset(coalesce(p_filas, '[]'::jsonb)) as f(
      calendar_id text, event_id text, serie_id text, titulo text, descripcion text,
      inicio timestamptz, fin timestamptz, todo_el_dia boolean, ocupa boolean,
      creado_por_rachel boolean)
    -- Un mismo evento puede caer en dos ventanas que se pisan; gana el nuevo.
    on conflict (calendar_id, event_id) do update set
      serie_id = excluded.serie_id, titulo = excluded.titulo,
      descripcion = excluded.descripcion, inicio = excluded.inicio, fin = excluded.fin,
      todo_el_dia = excluded.todo_el_dia, ocupa = excluded.ocupa,
      creado_por_rachel = excluded.creado_por_rachel, actualizado = now()
    returning 1
  )
  select count(*)::int from nuevas;
$$;

create or replace function gcal_reemplazar(
  p_calendar_id text, p_desde timestamptz, p_hasta timestamptz, p_filas jsonb
) returns int
language plpgsql as $$
begin
  delete from gcal_ocurrencias
  where calendar_id = p_calendar_id
    and inicio >= p_desde and inicio < p_hasta;
  return gcal_insertar(p_filas);
end;
$$;

-- Tras una escritura de Rachel: se refresca solo esa serie (o ese evento
-- suelto) sin esperar al cron.
create or replace function gcal_reemplazar_serie(
  p_calendar_id text, p_serie_id text, p_filas jsonb
) returns int
language plpgsql as $$
begin
  delete from gcal_ocurrencias
  where calendar_id = p_calendar_id
    and (serie_id = p_serie_id or event_id = p_serie_id);
  return gcal_insertar(p_filas);
end;
$$;

-- Los calendarios que ya no se ven (desmarcados o borrados en Google) se
-- limpian enteros, para que no sigan ocupando tiempo.
create or replace function gcal_quitar_calendarios(p_vigentes text[]) returns int
language sql as $$
  with borradas as (
    delete from gcal_ocurrencias
    where not (calendar_id = any (coalesce(p_vigentes, '{}')))
    returning 1
  )
  select count(*)::int from borradas;
$$;


-- ═══════════════════════════════════════════════════════════════
-- Vistas · las mismas preguntas, ahora sobre Google
--
-- Se borran y se recrean (no `create or replace`) porque ganan una columna,
-- `ocupa`, y Postgres no deja cambiar las columnas de una vista existente.
-- v_agenda_hoy depende de v_agenda_horizonte y cae con el cascade.
-- ═══════════════════════════════════════════════════════════════

drop view if exists v_agenda_hoy;
drop view if exists v_agenda_horizonte cascade;

create view v_agenda_horizonte
with (security_invoker = true) as
with cfg as (
  select rachel_tz() as z, rachel_hoy() as hoy
)
-- Lo que hay en Google. Un evento de varios días aparece en su primer día.
-- Los de todo el día salen con minutos = 0: avisan, no suman horas.
select
  (o.inicio at time zone cfg.z)::date                         as dia,
  'evento'::text                                              as origen,
  o.id                                                        as ref_id,
  null::uuid                                                  as task_id,
  o.titulo,
  'Calendario'::text                                          as contexto,
  '#F59E0B'::text                                             as color,
  o.inicio,
  o.fin,
  'confirmado'::text                                          as estado,
  case when o.todo_el_dia then 0
       else round(extract(epoch from (o.fin - o.inicio)) / 60.0)::int end as minutos,
  o.ocupa
from gcal_ocurrencias o
cross join cfg
where (o.inicio at time zone cfg.z)::date between cfg.hoy and cfg.hoy + 13

union all

-- Bloques de trabajo que Rachel colocó (sin cambios desde 0007)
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
  round(extract(epoch from (sb.fin - sb.inicio)) / 60.0)::int,
  true
from scheduled_blocks sb
join tasks t          on t.id = sb.task_id
left join contexts c  on c.id = t.context_id
cross join cfg
where sb.estado in ('sugerido', 'confirmado', 'cumplido')
  and (sb.inicio at time zone cfg.z)::date between cfg.hoy and cfg.hoy + 13;


create view v_agenda_hoy
with (security_invoker = true) as
select origen, ref_id, task_id, titulo, contexto, color, inicio, fin, estado, minutos, ocupa
from v_agenda_horizonte
where dia = rachel_hoy();


-- ─────────────────────────────────────────────────────────────
-- v_carga_semanal · lo que ocupa en Google pesa como una clase
-- (va a `horas_fijas`, no gasta el tope de estudio; ver 0007)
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
    coalesce(sum(extract(epoch from (o.fin - o.inicio)) / 3600.0), 0) as horas
  from dias d
  left join gcal_ocurrencias o
         on o.ocupa
        and (o.inicio at time zone d.z)::date = d.dia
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
  round(f.horas::numeric, 1)                              as horas_fijas,
  round(a.horas::numeric, 1)                              as horas_agendadas,
  round((f.horas + a.horas)::numeric, 1)                  as horas_comprometidas,
  round(greatest(0, d.horas_despierto - f.horas - a.horas)::numeric, 1)
                                                          as horas_libres,
  d.horas_max_por_dia,
  (a.horas > d.horas_max_por_dia
   or (f.horas + a.horas) > d.horas_despierto)            as sobrecargado
from dias d
join fijas     f on f.dia = d.dia
join agendadas a on a.dia = d.dia
order by d.dia;


-- ─────────────────────────────────────────────────────────────
-- v_tareas_en_riesgo · el tiempo ocupado en Google también resta
--
-- Antes solo restaba `fixed_blocks`: una cita de tres horas no quitaba tiempo
-- a una entrega. Ahora resta todo lo que ocupa en el calendario.
-- ─────────────────────────────────────────────────────────────
create or replace view v_tareas_en_riesgo
with (security_invoker = true) as
with cfg as (
  select
    timezone as z,
    extract(epoch from (hora_dormir - hora_despertar)) / 60.0 as min_despierto
  from settings where id
),
pend as (
  select
    t.id,
    t.titulo,
    t.context_id,
    t.fecha_limite,
    t.no_antes_de,
    t.prioridad,
    t.peso_nota,
    (t.duracion_estimada_min - t.progreso_min) as restante_min
  from tasks t
  where t.estado in ('pendiente', 'en_progreso')
    and t.fecha_limite is not null
    and t.duracion_estimada_min > t.progreso_min
),
libre as (
  select
    p.id as task_id,
    coalesce(sum(
      greatest(0, cfg.min_despierto - coalesce((
        select sum(extract(epoch from (o.fin - o.inicio)) / 60.0)
        from gcal_ocurrencias o
        where o.ocupa
          and (o.inicio at time zone cfg.z)::date = g.dia
      ), 0))
    ), 0) as libre_min
  from pend p
  cross join cfg
  cross join lateral generate_series(
    greatest(
      (now()                              at time zone cfg.z)::date,
      (coalesce(p.no_antes_de, now())     at time zone cfg.z)::date
    ),
    (p.fecha_limite at time zone cfg.z)::date,
    interval '1 day'
  ) as g(dia)
  group by p.id
)
select
  p.id,
  p.titulo,
  coalesce(c.nombre, 'Sin contexto')                    as contexto,
  coalesce(c.color, '#8B8FA8')                          as color,
  p.fecha_limite,
  p.prioridad,
  p.peso_nota,
  p.restante_min,
  round(coalesce(l.libre_min, 0))::int                  as libre_min,
  round(coalesce(l.libre_min, 0) - p.restante_min)::int as holgura_min,
  (coalesce(l.libre_min, 0) < p.restante_min)           as imposible,
  (p.fecha_limite < now())                              as vencida
from pend p
left join contexts c on c.id = p.context_id
left join libre    l on l.task_id = p.id
order by (coalesce(l.libre_min, 0) - p.restante_min) asc;


-- ═══════════════════════════════════════════════════════════════
-- Seguridad
-- ═══════════════════════════════════════════════════════════════

-- RLS activado y SIN políticas: solo la service_role (Edge Functions) entra.
alter table gcal_ocurrencias enable row level security;
alter table gcal_estado      enable row level security;
alter table gcal_propuestas  enable row level security;

-- Las funciones de reemplazo tampoco son para anon.
revoke execute on function gcal_insertar(jsonb)                                  from public, anon, authenticated;
revoke execute on function gcal_reemplazar(text, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function gcal_reemplazar_serie(text, text, jsonb)             from public, anon, authenticated;
revoke execute on function gcal_quitar_calendarios(text[])                      from public, anon, authenticated;

-- Las vistas mantienen sus permisos de siempre. Con security_invoker, anon no
-- ve las filas de Google aunque pueda consultar la vista.
grant select on v_agenda_horizonte, v_agenda_hoy, v_carga_semanal, v_tareas_en_riesgo
  to anon, authenticated;
