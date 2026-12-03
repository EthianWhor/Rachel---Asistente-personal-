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
  borrarEvento, ErrorGoogleAuth, leerEvento, listarCalendarios, listarEventos,
  listarInstancias, modificarEvento,
} from './google.ts';
import {
  debeAvisarFalla, mapearEvento, rruleConHasta, type EventoGoogle, type FilaOcurrencia,
} from './gcal.ts';
import { leerAjustes } from './db.ts';
import { aInstante, fechaLocal } from './planner.ts';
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

/* ═══════════════ Propuestas confirmadas con botones ═══════════════ */

export interface PayloadCerrar {
  ultimo_dia: string;
  series: { serie_id: string; calendar_id: string; titulo: string }[];
}

export interface PayloadBorrar {
  calendar_id: string;
  event_id: string;     // la serie entera o una sola ocurrencia
  titulo: string;
  serie: boolean;
}

/**
 * Ejecuta lo que Ethian acaba de confirmar con ✅.
 *
 * La propuesta se RECLAMA antes de tocar Google: un solo `update … where
 * estado = 'pendiente'`. Si el botón se pulsa dos veces, o llegan las dos
 * pulsaciones a la vez, solo una gana; la otra ve que ya no está pendiente y
 * no repite nada.
 */
export async function aplicarPropuesta(sb: SupabaseClient, id: string): Promise<string> {
  const { data: p, error } = await sb.from('gcal_propuestas')
    .update({ estado: 'aplicada' })
    .eq('id', id).eq('estado', 'pendiente')
    .select('accion, payload')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!p) return 'Eso ya se había hecho';

  const { timezone: tz } = await leerAjustes(sb);
  try {
    if (p.accion === 'cerrar') {
      const { ultimo_dia, series } = p.payload as PayloadCerrar;
      const cerradas: string[] = [];
      const fallidas: string[] = [];
      for (const s of series) {
        try {
          const ev = await leerEvento(s.calendar_id, s.serie_id);
          if (!ev.recurrence?.length) throw new Error('ya no se repite');
          const todoElDia = Boolean(ev.start?.date);
          await modificarEvento(s.calendar_id, s.serie_id, {
            recurrence: rruleConHasta(ev.recurrence, ultimo_dia, todoElDia, tz),
          });
          await refrescarSerie(sb, s.calendar_id, s.serie_id).catch(() => {});
          cerradas.push(s.titulo);
        } catch (e) {
          if (e instanceof ErrorGoogleAuth) throw e;
          fallidas.push(`${s.titulo} (${(e as Error).message})`);
        }
      }
      if (!cerradas.length) throw new Error(fallidas.join('; '));
      return `✅ Cerradas ${cerradas.length}: ${cerradas.join(', ')}` +
        (fallidas.length ? `\n⚠️ No pude: ${fallidas.join('; ')}` : '');
    }

    const b = p.payload as PayloadBorrar;
    try {
      await borrarEvento(b.calendar_id, b.event_id);
    } catch (e) {
      // Ya no estaba: el resultado es el mismo que se pidió.
      if (!/HTTP 404|HTTP 410/.test((e as Error).message)) throw e;
    }
    await refrescarSerie(sb, b.calendar_id, b.event_id).catch(() => {});
    return `🗑 Borrado: ${b.titulo}`;
  } catch (e) {
    await sb.from('gcal_propuestas').update({ estado: 'fallida' }).eq('id', id);
    if (e instanceof ErrorGoogleAuth) return '⚠️ Perdí el permiso de Google Calendar, así que no terminé. Revisa tu calendario.';
    return `⚠️ No pude hacerlo: ${(e as Error).message}`;
  }
}

/** ✖️: solo descarta lo que seguía pendiente. */
export async function descartarPropuesta(sb: SupabaseClient, id: string): Promise<string> {
  const { data } = await sb.from('gcal_propuestas')
    .update({ estado: 'descartada' })
    .eq('id', id).eq('estado', 'pendiente')
    .select('id').maybeSingle();
  return data ? 'Listo, no toqué nada' : 'Eso ya se había resuelto';
}

/* ═══════════════ Lecturas ═══════════════ */

/**
 * Lo que se viene desde mañana hasta dentro de `dias`, para el resumen de la
 * mañana. Lo de hoy ya sale en la agenda del día.
 *
 * Sin la rutina: una serie que ocurre dos o más veces en las próximas dos
 * semanas (las clases, el gimnasio) llenaría la lista y taparía lo que de
 * verdad hay que recordar —un cumpleaños, una cita, el pago del mes—.
 */
export async function leerProximasFechas(
  sb: SupabaseClient, tz: string, dias = 7,
): Promise<{ titulo: string; inicio: string; todo_el_dia: boolean }[]> {
  const manana = aInstante(fechaLocal(new Date(), tz), 0, tz) + DIA_MS;
  const { data, error } = await sb.from('gcal_ocurrencias')
    .select('titulo, inicio, todo_el_dia, serie_id')
    .gte('inicio', new Date(manana).toISOString())
    .lt('inicio', new Date(manana + 14 * DIA_MS).toISOString())
    .order('inicio');
  if (error) throw new Error(`No pude leer las próximas fechas: ${error.message}`);

  const veces = new Map<string, number>();
  for (const f of data ?? []) if (f.serie_id) veces.set(f.serie_id, (veces.get(f.serie_id) ?? 0) + 1);

  const hasta = new Date(manana + dias * DIA_MS).toISOString();
  return (data ?? [])
    .filter((f) => f.inicio < hasta && (!f.serie_id || veces.get(f.serie_id)! < 2))
    .map(({ titulo, inicio, todo_el_dia }) => ({ titulo, inicio, todo_el_dia }));
}

export async function leerEstadoSync(
  sb: SupabaseClient,
): Promise<{ ultima_sync_ok: string | null; error: string | null }> {
  const { data } = await sb.from('gcal_estado')
    .select('ultima_sync_ok, error').eq('id', true).maybeSingle();
  return { ultima_sync_ok: data?.ultima_sync_ok ?? null, error: data?.error ?? null };
}
