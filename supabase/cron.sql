-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0003_cron.sql
-- Programa el envío de recordatorios cada 15 minutos.
--
-- ⚠️  ESTE ARCHIVO NO SE EJECUTA SOLO CON `supabase db push`.
--     Lleva la URL de tu proyecto y necesita la service_role key, así que
--     se pega a mano en el SQL Editor del dashboard, UNA SOLA VEZ, tras
--     reemplazar los dos marcadores de abajo.
--
--     Nunca hagas commit de este archivo con la clave real dentro.
-- ═══════════════════════════════════════════════════════════════


-- ── 1 · Extensiones ─────────────────────────────────────────
-- También puedes activarlas desde Database → Extensions en el dashboard.
create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net  with schema extensions;


-- ── 2 · Guardar la service_role key en Vault ────────────────
-- Vault la cifra en reposo: mucho mejor que dejarla escrita en el cron.
-- Reemplaza PEGA_AQUI_TU_SERVICE_ROLE_KEY antes de ejecutar.
select vault.create_secret(
  'PEGA_AQUI_TU_SERVICE_ROLE_KEY',
  'rachel_service_key',
  'Permite que pg_cron invoque las Edge Functions de Rachel'
);


-- ── 3 · El trabajo programado ───────────────────────────────
-- La URL ya lleva tu project ref. Solo falta la clave de arriba.
--
-- Cada 15 minutos: la función mira qué recordatorios vencieron y los manda.
-- Es idempotente, así que una ejecución de más no duplica mensajes.
select cron.schedule(
  'rachel-recordatorios',
  '*/15 * * * *',
  $cron$
    select net.http_post(
      url     := 'https://TU_PROJECT_REF.supabase.co/functions/v1/send-reminders',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret from vault.decrypted_secrets
          where name = 'rachel_service_key'
        )
      ),
      body                 := '{}'::jsonb,
      timeout_milliseconds := 8000
    );
  $cron$
);


-- ── 4 · El espejo de Google Calendar ────────────────────────
-- Cada 15 minutos `gcal-sync` vuelve a leer el calendario de Ethian
-- (desde ayer hasta dentro de 60 días) y reemplaza la copia en
-- `gcal_ocurrencias`. Idempotente: una pasada de más solo reescribe lo mismo.
-- Un timeout más largo: con varios calendarios tarda unos segundos.
select cron.schedule(
  'rachel-gcal',
  '*/15 * * * *',
  $cron$
    select net.http_post(
      url     := 'https://TU_PROJECT_REF.supabase.co/functions/v1/gcal-sync',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (
          select decrypted_secret from vault.decrypted_secrets
          where name = 'rachel_service_key'
        )
      ),
      body                 := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  $cron$
);


-- ── Comprobaciones ──────────────────────────────────────────
-- Ver los trabajos programados:
--     select jobid, jobname, schedule, active from cron.job;
--
-- Ver las últimas ejecuciones (y si fallaron):
--     select jobid, status, return_message, start_time
--     from cron.job_run_details order by start_time desc limit 10;
--
-- Ver las respuestas HTTP que devolvió la función:
--     select id, status_code, content from net._http_response
--     order by created desc limit 10;
--
-- Probar el envío ahora mismo, sin esperar al cron:
--     update reminders set enviar_en = now(), estado = 'pendiente'
--     where id = 'EL_UUID_QUE_QUIERAS';
--
-- Quitar el trabajo:
--     select cron.unschedule('rachel-recordatorios');
--     select cron.unschedule('rachel-gcal');
