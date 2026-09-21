-- ═══════════════════════════════════════════════════════════════
-- Rachel · seed.sql
-- Horarios reales de Ethian · semestre 2026-2
--
-- Convención de dia_semana (la de Postgres):
--     0 = domingo   1 = lunes   2 = martes   3 = miércoles
--     4 = jueves    5 = viernes 6 = sábado
--
-- Este archivo es idempotente: se puede volver a ejecutar sin
-- duplicar nada.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- Configuración personal
--
-- hora_min_agenda/hora_max_agenda acotan DÓNDE puede agendar Rachel,
-- y es distinto de hora_despertar/hora_dormir, que miden cuánto del día
-- está comprometido. Ethian se levanta a las 6 y los martes tiene clase
-- a las 7, pero no quiere trabajo autónomo antes de las 8:30.
--
-- horas_max_por_dia = 3 es el número que dispara el aviso de
-- «no alcanza». Es el tope de trabajo AUTÓNOMO que Rachel puede
-- agendar, aparte de clases y turnos. Con 46,5 h semanales ya
-- comprometidas, 3 h/día (21 h/semana) es lo realista.
-- ─────────────────────────────────────────────────────────────
update settings set
  nombre              = 'Ethian',
  timezone            = 'America/Bogota',
  hora_despertar      = '06:00',
  hora_dormir         = '23:00',
  hora_resumen_diario = '07:00',
  hora_min_agenda     = '08:30',   -- Ethian no madruga a estudiar
  hora_max_agenda     = '22:00',
  horas_max_por_dia   = 3
where id;


-- ─────────────────────────────────────────────────────────────
-- Las cuatro vidas: la universidad y tres trabajos
-- ─────────────────────────────────────────────────────────────
insert into contexts (nombre, tipo, color) values
  ('Universidad',         'estudio', '#7B2FF7'),   -- morado
  ('Digital Accelerator', 'trabajo', '#2B6CFF'),   -- azul
  ('ME Inmobiliaria',     'trabajo', '#22D3EE'),   -- cian
  ('EKS',                 'trabajo', '#C026D3')    -- magenta
on conflict (nombre) do nothing;


-- ─────────────────────────────────────────────────────────────
-- Clases · 6 materias, 20 h semanales
-- ─────────────────────────────────────────────────────────────
insert into fixed_blocks (context_id, titulo, dia_semana, hora_inicio, hora_fin)
select c.id, v.titulo, v.dia, v.inicio, v.fin
from contexts c
cross join (values
  ('Redes y Comunicación de Datos',      1, time '09:00', time '11:00'),
  ('Redes y Comunicación de Datos',      3, time '09:00', time '11:00'),
  ('FUGE',                               1, time '14:00', time '16:00'),
  ('Diseño y Arquitectura de Software',  1, time '16:00', time '18:00'),
  ('Diseño y Arquitectura de Software',  3, time '16:00', time '18:00'),
  ('Liderazgo en Ingeniería',            2, time '07:00', time '09:00'),
  ('Desarrollo Móvil',                   2, time '17:00', time '19:00'),
  ('Desarrollo Móvil',                   4, time '17:00', time '19:00'),
  ('Core III',                           3, time '14:00', time '16:00'),
  ('Gestión de Proyectos',               4, time '11:00', time '13:00')
) as v(titulo, dia, inicio, fin)
where c.nombre = 'Universidad'
  and not exists (
    select 1 from fixed_blocks fb
    where fb.context_id = c.id
      and fb.titulo = v.titulo
      and fb.dia_semana = v.dia
  );


-- ─────────────────────────────────────────────────────────────
-- Digital Accelerator · sin horario fijo, solo dos reuniones
-- El resto del trabajo lo agenda Rachel en los huecos libres.
-- ─────────────────────────────────────────────────────────────
insert into fixed_blocks (context_id, titulo, dia_semana, hora_inicio, hora_fin)
select c.id, 'Reunión semanal', v.dia, v.inicio, v.fin
from contexts c
cross join (values
  (1, time '11:00', time '11:30'),
  (4, time '10:00', time '10:30')
) as v(dia, inicio, fin)
where c.nombre = 'Digital Accelerator'
  and not exists (
    select 1 from fixed_blocks fb
    where fb.context_id = c.id and fb.dia_semana = v.dia
  );


-- ─────────────────────────────────────────────────────────────
-- ME Inmobiliaria · presencia esperada en oficina
--
-- El martes va de 10:30 a 15:00 en vez de la franja completa
-- entre clases: los desplazamientos desde y hacia la universidad
-- se descuentan a propósito, para que Rachel no agende estudio
-- en tiempo de transporte.
-- ─────────────────────────────────────────────────────────────
insert into fixed_blocks (context_id, titulo, dia_semana, hora_inicio, hora_fin)
select c.id, 'Oficina', v.dia, v.inicio, v.fin
from contexts c
cross join (values
  (2, time '10:30', time '15:00'),
  (5, time '10:00', time '19:00')
) as v(dia, inicio, fin)
where c.nombre = 'ME Inmobiliaria'
  and not exists (
    select 1 from fixed_blocks fb
    where fb.context_id = c.id and fb.dia_semana = v.dia
  );


-- ─────────────────────────────────────────────────────────────
-- EKS · turnos de fin de semana
-- ─────────────────────────────────────────────────────────────
insert into fixed_blocks (context_id, titulo, dia_semana, hora_inicio, hora_fin)
select c.id, 'Turno EKS', v.dia, v.inicio, v.fin
from contexts c
cross join (values
  (6, time '11:00', time '18:30'),
  (0, time '11:00', time '15:30')
) as v(dia, inicio, fin)
where c.nombre = 'EKS'
  and not exists (
    select 1 from fixed_blocks fb
    where fb.context_id = c.id and fb.dia_semana = v.dia
  );


-- ─────────────────────────────────────────────────────────────
-- Resumen de la carga fija
--
--   Lunes      6,5 h   Redes · DA · FUGE · Diseño y Arq.
--   Martes     8,5 h   Liderazgo · ME oficina · Móvil
--   Miércoles  6,0 h   Redes · Core III · Diseño y Arq.
--   Jueves     4,5 h   DA · Gestión de Proyectos · Móvil
--   Viernes    9,0 h   ME oficina
--   Sábado     7,5 h   EKS
--   Domingo    4,5 h   EKS
--   ─────────────────
--   Total     46,5 h semanales antes de estudiar nada
-- ─────────────────────────────────────────────────────────────


-- ─────────────────────────────────────────────────────────────
-- Comprobación
-- ─────────────────────────────────────────────────────────────
-- select * from v_carga_semanal;
-- select * from v_agenda_hoy order by inicio;
-- select * from v_tareas_en_riesgo;
