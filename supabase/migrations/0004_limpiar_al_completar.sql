-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0004_limpiar_al_completar.sql
--
-- Al marcar una tarea como hecha, quedaban vivos sus bloques de agenda y
-- sus recordatorios. Efecto observado: Ethian pulsó "✅ Hecho" en Telegram
-- y siguieron en cola 10 avisos y 7 bloques ocupando su calendario.
--
-- Va en la base y no en el código porque una tarea se puede completar por
-- cuatro caminos —el botón de Telegram, la interfaz web, una herramienta de
-- Gemini o un UPDATE a mano— y ninguno debería poder olvidarse de limpiar.
-- Es el mismo criterio que tasks_sincronizar_completada.
-- ═══════════════════════════════════════════════════════════════

create or replace function tasks_limpiar_al_completar() returns trigger
language plpgsql as $$
begin
  if new.estado in ('hecha', 'cancelada')
     and old.estado not in ('hecha', 'cancelada') then

    -- Avisar de algo ya hecho es peor que no avisar.
    delete from reminders
     where task_id = new.id
       and estado  = 'pendiente';

    -- Los bloques futuros liberan el tiempo para otras tareas.
    delete from scheduled_blocks
     where task_id = new.id
       and estado in ('sugerido', 'confirmado')
       and inicio > now();

    -- Los pasados se conservan como historial de lo que sí se trabajó.
    update scheduled_blocks
       set estado = 'cumplido'
     where task_id = new.id
       and estado  = 'confirmado'
       and inicio <= now();
  end if;

  return new;
end;
$$;

-- AFTER, no BEFORE: modifica otras tablas, no la fila que se está guardando.
drop trigger if exists tasks_limpiar on tasks;
create trigger tasks_limpiar
  after update of estado on tasks
  for each row execute function tasks_limpiar_al_completar();


-- ── Limpieza de lo que ya quedó colgando ────────────────────
delete from reminders r
 using tasks t
 where r.task_id = t.id
   and t.estado in ('hecha', 'cancelada')
   and r.estado  = 'pendiente';

delete from scheduled_blocks sb
 using tasks t
 where sb.task_id = t.id
   and t.estado in ('hecha', 'cancelada')
   and sb.estado in ('sugerido', 'confirmado')
   and sb.inicio > now();

update scheduled_blocks sb
   set estado = 'cumplido'
  from tasks t
 where sb.task_id = t.id
   and t.estado in ('hecha', 'cancelada')
   and sb.estado  = 'confirmado'
   and sb.inicio <= now();
