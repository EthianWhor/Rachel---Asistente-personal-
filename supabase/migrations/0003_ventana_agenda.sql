-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0003_ventana_agenda.sql
--
-- Separa dos ideas que hasta ahora estaban mezcladas:
--
--   hora_despertar / hora_dormir
--       Cuándo está despierto Ethian. Sirve para medir qué proporción
--       de su día está comprometida (v_carga_semanal).
--
--   hora_min_agenda / hora_max_agenda
--       La franja en la que Rachel PUEDE colocar trabajo autónomo.
--       Es más estrecha a propósito.
--
-- Confundirlas daba resultados absurdos: el planificador proponía
-- estudiar a las 06:00. Pero subir hora_despertar a las 08:30 sería
-- incorrecto, porque los martes hay clase a las 07:00 y esas horas sí
-- cuentan como día comprometido.
-- ═══════════════════════════════════════════════════════════════

alter table settings
  add column if not exists hora_min_agenda time not null default '08:30',
  add column if not exists hora_max_agenda time not null default '22:00';

-- La ventana de agenda tiene que estar dentro del día despierto y tener
-- sentido, o el planificador no encontraría ningún hueco.
alter table settings drop constraint if exists settings_ventana_valida;
alter table settings add constraint settings_ventana_valida
  check (hora_max_agenda > hora_min_agenda);

comment on column settings.hora_min_agenda is
  'Lo más temprano que Rachel puede agendar trabajo autónomo. No es la hora de despertar.';
comment on column settings.hora_max_agenda is
  'Lo más tarde que Rachel puede agendar trabajo autónomo.';
