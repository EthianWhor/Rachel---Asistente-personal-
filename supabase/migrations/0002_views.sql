-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0002_views.sql
-- Vistas de lectura. La app y el bot de Telegram leen
-- de aquí; ninguno arma consultas a mano.
--
-- Todas las vistas usan `security_invoker = true` para que respeten
-- las políticas RLS de quien consulta, en vez de las del dueño.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- Helpers de zona horaria.
-- Todo se almacena en UTC; estas funciones traducen a la zona de
-- Ethian en el único momento en que importa: al presentar.
-- ─────────────────────────────────────────────────────────────
create or replace function rachel_tz() returns text
language sql stable as $$
  select timezone from settings where id;
$$;

create or replace function rachel_hoy() returns date
language sql stable as $$
  select (now() at time zone rachel_tz())::date;
$$;


-- ─────────────────────────────────────────────────────────────
-- v_agenda_hoy · el día de Ethian, hora por hora
-- Une lo inamovible (clases, turnos) con lo que Rachel agendó.
-- ─────────────────────────────────────────────────────────────
create or replace view v_agenda_hoy
with (security_invoker = true) as
with hoy as (
  select rachel_hoy() as d, rachel_tz() as z
)
-- Bloques fijos que caen en el día de la semana de hoy
select
  'fijo'::text                                   as origen,
  fb.id                                          as ref_id,
  null::uuid                                     as task_id,
  fb.titulo,
  c.nombre                                       as contexto,
  c.color,
  ((hoy.d + fb.hora_inicio) at time zone hoy.z)  as inicio,
  ((hoy.d + fb.hora_fin)    at time zone hoy.z)  as fin,
  'confirmado'::text                             as estado,
  round(extract(epoch from (fb.hora_fin - fb.hora_inicio)) / 60.0)::int as minutos
from fixed_blocks fb
join contexts c on c.id = fb.context_id and c.activo
cross join hoy
where fb.dia_semana  = extract(dow from hoy.d)::smallint
  and fb.valido_desde <= hoy.d
  and (fb.valido_hasta is null or fb.valido_hasta >= hoy.d)

union all

-- Bloques de trabajo que Rachel colocó para hoy
select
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
cross join hoy
where (sb.inicio at time zone hoy.z)::date = hoy.d
  and sb.estado in ('sugerido', 'confirmado', 'cumplido');


-- ─────────────────────────────────────────────────────────────
-- v_carga_semanal · ¿alcanza el tiempo esta semana?
-- Una fila por cada uno de los próximos 7 días. La columna
-- `sobrecargado` es la que dispara el estado visual `alert` del orbe.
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
  to_char(d.dia, 'Dy')                                   as dia_corto,
  (d.dia = d.hoy)                                        as es_hoy,
  round(d.horas_despierto::numeric, 1)                   as horas_despierto,
  round(f.horas::numeric, 1)                             as horas_fijas,
  round(a.horas::numeric, 1)                             as horas_agendadas,
  round((f.horas + a.horas)::numeric, 1)                 as horas_comprometidas,
  round(greatest(0, d.horas_despierto - f.horas - a.horas)::numeric, 1) as horas_libres,
  d.horas_max_por_dia,
  -- Sobrecarga: o el trabajo agendado supera el tope diario que
  -- Ethian se fijó, o simplemente no cabe en las horas despierto.
  (a.horas > d.horas_max_por_dia
   or (f.horas + a.horas) > d.horas_despierto)           as sobrecargado
from dias d
join fijas     f on f.dia = d.dia
join agendadas a on a.dia = d.dia
order by d.dia;


-- ─────────────────────────────────────────────────────────────
-- v_tareas_en_riesgo · lo que no va a caber
--
-- Estima el tiempo libre entre hoy y la fecha límite de cada tarea
-- descontando solo los bloques fijos. Es deliberadamente optimista:
-- si aun así la tarea no cabe, es imposible con certeza. El cálculo
-- fino (descontando también otras tareas ya agendadas) lo hace el
-- planificador en _shared/planner.ts.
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
        select sum(extract(epoch from (fb.hora_fin - fb.hora_inicio)) / 60.0)
        from fixed_blocks fb
        where fb.dia_semana   = extract(dow from g.dia)::smallint
          and fb.valido_desde <= g.dia
          and (fb.valido_hasta is null or fb.valido_hasta >= g.dia)
          and exists (select 1 from contexts c
                      where c.id = fb.context_id and c.activo)
      ), 0))
    ), 0) as libre_min
  from pend p
  cross join cfg
  cross join lateral generate_series(
    (now() at time zone cfg.z)::date,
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


-- ─────────────────────────────────────────────────────────────
-- Permisos explícitos para el modo usuario único
-- ─────────────────────────────────────────────────────────────
grant select on v_agenda_hoy, v_carga_semanal, v_tareas_en_riesgo
  to anon, authenticated;

grant execute on function rachel_tz(), rachel_hoy()
  to anon, authenticated;
