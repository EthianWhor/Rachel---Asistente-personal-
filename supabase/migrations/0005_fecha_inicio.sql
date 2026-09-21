-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0005_fecha_inicio.sql
--
-- Añade la única fecha que faltaba: cuándo se PUEDE empezar algo.
--
-- Hasta ahora el sistema era enteramente deadline-driven — sabía cuándo una
-- tarea vencía y nada más. Efecto observado: Ethian le dijo a Rachel por
-- Telegram que el laboratorio lo empezaba el viernes, Rachel contestó que sin
-- problema, y el dashboard siguió mostrándolo agendado para hoy. No fue un
-- despiste del modelo: la frase no tenía dónde guardarse.
--
-- Aprovecha para arreglar dos vistas que daban por sentado que todo empieza
-- hoy, y para separar la agenda de un día de la agenda de un rango.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- tasks.no_antes_de · la cota inferior
--
-- Sin CHECK contra fecha_limite a propósito. Una ventana contradictoria
-- ("empiézalo el lunes, entrégalo el domingo") debe producir un aviso hablado
-- —el riesgo `ventana_imposible` del planificador— y no un INSERT rechazado
-- que deje a Rachel sin poder registrar nada. Es el mismo criterio que el
-- saneamiento de peso_nota en tools.ts: corregir y avisar, no romper.
-- ─────────────────────────────────────────────────────────────
alter table tasks
  add column if not exists no_antes_de timestamptz;

comment on column tasks.no_antes_de is
  'Lo más pronto que el planificador puede colocar trabajo de esta tarea. '
  'Null = se puede empezar ya. No es la fecha límite.';

create index if not exists tasks_no_antes_de_idx
  on tasks (no_antes_de) where no_antes_de is not null;


-- ─────────────────────────────────────────────────────────────
-- v_agenda_horizonte · la agenda de los próximos 14 días
--
-- v_agenda_hoy solo sabía de hoy, así que no había forma de dibujar el horario
-- de otro día. 14 días es el mismo HORIZONTE_DIAS del planificador: mostrar
-- más allá sería mostrar días que nadie ha planificado.
--
-- v_agenda_hoy se redefine encima de esta, para no mantener la misma unión en
-- dos sitios. Conserva sus diez columnas, en el mismo orden: el dashboard y
-- send-reminders siguen leyéndola igual.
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
  and (sb.inicio at time zone cfg.z)::date between cfg.hoy and cfg.hoy + 13;


create or replace view v_agenda_hoy
with (security_invoker = true) as
select origen, ref_id, task_id, titulo, contexto, color, inicio, fin, estado, minutos
from v_agenda_horizonte
where dia = rachel_hoy();


-- ─────────────────────────────────────────────────────────────
-- v_tareas_en_riesgo · contar el tiempo libre desde cuando toca
--
-- La versión de 0002 arrancaba el generate_series en now()::date siempre. Con
-- una tarea aplazada al viernes eso sumaba los días de por medio como si
-- estuvieran disponibles, y la vista informaba de holgura que no existe:
-- justo el tipo de dato falso que hace que Rachel diga "alcanza" cuando no.
--
-- Se repite la definición completa porque un CREATE OR REPLACE VIEW no puede
-- cambiar solo un CTE.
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


-- ─────────────────────────────────────────────────────────────
-- Permisos (modo usuario único, ver la nota de 0001)
-- ─────────────────────────────────────────────────────────────
grant select on v_agenda_horizonte to anon, authenticated;
grant select on v_agenda_hoy, v_tareas_en_riesgo to anon, authenticated;
