/**
 * Rachel · el espejo de Google Calendar
 *
 * Une la red (`google.ts`), las decisiones puras (`gcal.ts`) y la base.
 *
 * - `sincronizarCalendario`: la relectura completa de la ventana. La llama
 *   `gcal-sync` cada 15 minutos.
 * - `refrescarSerie`: lo mismo para una sola serie, justo después de que Rachel
 *   escribe en Google. Así «agrégame X» y «¿qué tengo el jueves?» no se
 *   contradicen durante 15 minutos.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  ErrorGoogleAuth, leerEvento, listarCalendarios, listarEventos, listarInstancias,
} from './google.ts';
import { debeAvisarFalla, mapearEvento, type EventoGoogle, type FilaOcurrencia } from './gcal.ts';
import { leerAjustes } from './db.ts';
import { enviarMensaje } from './telegram.ts';

const DIA_MS = 86_400_000;

/** Desde ayer hasta dentro de 60 días: lo que planifica y avisa Rachel. */
export function ventana(ahora = new Date()): { desde: string; hasta: string } {
  return {
    desde: new Date(ahora.getTime() - DIA_MS).toISOString(),
    hasta: new Date(ahora.getTime() + 60 * DIA_MS).toISOString(),
  };
}

const AVISO_PERMISO =
  '⚠️ Perdí el acceso a tu Google Calendar, así que tu agenda puede estar ' +
  'desactualizada.\n\nPara reconectarlo, en el PC:\n' +
  '<code>node --env-file=.env.local scripts/google-autorizar.mjs</code>\n' +
  'y luego vuelve a cargar <code>GOOGLE_REFRESH_TOKEN</code> en Supabase.';

function filasDe(eventos: EventoGoogle[], calendarId: string, tz: string): FilaOcurrencia[] {
  return eventos
    .map((e) => mapearEvento(e, calendarId, tz))
    .filter((f): f is FilaOcurrencia => f !== null);
}

/* ═══════════════ Sincronización completa ═══════════════ */

export async function sincronizarCalendario(
  sb: SupabaseClient,
): Promise<{ calendarios: number; filas: number; fallidos: string[] }> {
  const { timezone: tz } = await leerAjustes(sb);
  const { desde, hasta } = ventana();

  let calendarios: { id: string; summary: string }[];
  try {
    calendarios = await listarCalendarios();
  } catch (e) {
    await registrarFalla(sb, e as Error);
    throw e;
  }

  let filas = 0;
  const fallidos: string[] = [];

  for (const c of calendarios) {
    try {
      const eventos = await listarEventos(c.id, desde, hasta);
      const { data, error } = await sb.rpc('gcal_reemplazar', {
        p_calendar_id: c.id, p_desde: desde, p_hasta: hasta, p_filas: filasDe(eventos, c.id, tz),
      });
      if (error) throw new Error(`No pude guardar ${c.summary}: ${error.message}`);
      filas += Number(data ?? 0);
    } catch (e) {
      // Un permiso caído afecta a todos: no tiene sentido seguir.
      if (e instanceof ErrorGoogleAuth) {
        await registrarFalla(sb, e);
        throw e;
      }
      // Otro fallo (un calendario compartido que ya no existe, un límite de
      // la API) no debe dejar a los demás sin refrescar. Su copia anterior se
      // conserva.
      console.warn(`[gcal-sync] ${c.summary}:`, (e as Error).message);
      fallidos.push(c.summary);
    }
  }

  // Los calendarios que ya no se ven dejan de ocupar tiempo.
  const { error: errQuitar } = await sb.rpc('gcal_quitar_calendarios', {
    p_vigentes: calendarios.map((c) => c.id),
  });
  if (errQuitar) console.warn('[gcal-sync] quitar calendarios:', errQuitar.message);

  await sb.from('gcal_estado').update({
    ultima_sync_ok: new Date().toISOString(),
    error: fallidos.length ? `Sin refrescar: ${fallidos.join(', ')}` : null,
    aviso_enviado: false,
  }).eq('id', true);

  return { calendarios: calendarios.length, filas, fallidos };
}

/**
 * Guarda el error y, si es un permiso caído, avisa por Telegram UNA vez.
 * El espejo no se toca: mejor una agenda de hace una hora que una vacía.
 */
async function registrarFalla(sb: SupabaseClient, e: Error): Promise<void> {
  const { data: estado } = await sb.from('gcal_estado')
    .select('aviso_enviado').eq('id', true).maybeSingle();

  let avisado = Boolean(estado?.aviso_enviado);
  if (e instanceof ErrorGoogleAuth && debeAvisarFalla(avisado)) {
    try {
      const { telegram_chat_id } = await leerAjustes(sb);
      if (telegram_chat_id) {
        await enviarMensaje(telegram_chat_id, AVISO_PERMISO);
        avisado = true;
      }
    } catch (err) {
      // Sin Telegram configurado no hay a quién avisar; se reintenta en la
      // próxima pasada.
      console.warn('[gcal-sync] no pude avisar por Telegram:', (err as Error).message);
    }
  }

  await sb.from('gcal_estado').update({ error: e.message, aviso_enviado: avisado }).eq('id', true);
}

/* ═══════════════ Refresco puntual ═══════════════ */

/**
 * Vuelve a leer de Google una serie (o un evento suelto) y reemplaza sus
 * filas en el espejo. Si el evento ya no existe, sus filas se borran.
 */
export async function refrescarSerie(
  sb: SupabaseClient, calendarId: string, eventId: string,
): Promise<void> {
  const { timezone: tz } = await leerAjustes(sb);
  const { desde, hasta } = ventana();

  let eventos: EventoGoogle[] = [];
  try {
    const ev = await leerEvento(calendarId, eventId);
    if (ev.recurrence?.length) {
      eventos = await listarInstancias(calendarId, eventId, desde, hasta);
    } else {
      eventos = [ev];
    }
  } catch (e) {
    // Borrado en Google: 404 o 410. Cualquier otra cosa sí es un error.
    if (!/HTTP 404|HTTP 410/.test((e as Error).message)) throw e;
  }

  // Mismo criterio que la sincronización: fuera de la ventana no se guarda.
  const filas = filasDe(eventos, calendarId, tz)
    .filter((f) => f.inicio >= desde && f.inicio < hasta);

  const { error } = await sb.rpc('gcal_reemplazar_serie', {
    p_calendar_id: calendarId, p_serie_id: eventId, p_filas: filas,
  });
  if (error) throw new Error(`No pude refrescar el evento: ${error.message}`);
}

/* ═══════════════ Lecturas ═══════════════ */

export async function leerEstadoSync(
  sb: SupabaseClient,
): Promise<{ ultima_sync_ok: string | null; error: string | null }> {
  const { data } = await sb.from('gcal_estado')
    .select('ultima_sync_ok, error').eq('id', true).maybeSingle();
  return { ultima_sync_ok: data?.ultima_sync_ok ?? null, error: data?.error ?? null };
}
