/**
 * Rachel · gcal-sync
 *
 * Relee de Google Calendar la ventana [ayer, +60 días] de todos los
 * calendarios visibles y la deja en `gcal_ocurrencias`. La llama pg_cron cada
 * 15 minutos (ver supabase/cron.sql).
 *
 *   POST {}  → { calendarios, filas, fallidos }
 */

import { admin, json } from '../_shared/db.ts';
import { sincronizarCalendario } from '../_shared/gcal-service.ts';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Solo POST.' }, 405);
  try {
    return json(await sincronizarCalendario(admin()));
  } catch (e) {
    const err = e as Error;
    console.error('[gcal-sync]', err);
    return json({ error: err.message }, 500);
  }
});
