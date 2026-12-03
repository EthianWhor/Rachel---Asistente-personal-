/**
 * Rachel · fechas y compromisos, contra la base de datos
 *
 * Lo que `events.ts` calcula en frío, aquí se lee y se escribe. La separación
 * es la misma que hay entre planner.ts y plan-service.ts, y por el mismo
 * motivo: la aritmética de calendario se puede probar sin una base de datos
 * delante, y este archivo no tiene nada que probar más allá de dos consultas.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Ocupado } from './planner.ts';
import { fechaLocal } from './planner.ts';
import { leerAjustes } from './db.ts';
import {
  diasEntre, instantesDeAviso, proximaOcurrencia, redactarAviso,
  type AjustesAviso, type Evento,
} from './events.ts';

const TIPOS_AVISO = ['evento_7d', 'evento_1d', 'evento_30min'];

/**
 * Más allá de esto no se encola nada. Un aviso pendiente once meses no aporta
 * —el cron lo recalcula cada quince minutos— y ocuparía el par único que va a
 * necesitar la ocurrencia de este año.
 */
const HORIZONTE_AVISOS_DIAS = 40;

/* ═══════════════ Lecturas ═══════════════ */

export async function leerEventosActivos(sb: SupabaseClient): Promise<Evento[]> {
  const { data, error } = await sb
    .from('events')
    .select('id, titulo, tipo, fecha, hora_inicio, duracion_min, repetir, descripcion')
    .eq('estado', 'activo');
  if (error) throw new Error(`No pude leer las fechas: ${error.message}`);
  return (data ?? []) as Evento[];
}

/**
 * Los compromisos con hora, como espacio que el planificador no puede tocar.
 *
 * Se lee de `v_agenda_horizonte` en vez de expandir la repetición otra vez en
 * TypeScript: la vista ya la expandió con `rachel_ocurre()`, y volver a
 * hacerlo aquí sería una tercera copia de la misma regla.
 *
 * Van sin `task_id` —no son trabajo de ninguna tarea, solo hueco perdido— y
 * con `cuenta_en_tope: false`, porque una cita no gasta la cuota diaria de
 * estudio. Ver el comentario de `Ocupado` en planner.ts.
 */
export async function leerEventosOcupados(sb: SupabaseClient): Promise<Ocupado[]> {
  const { data, error } = await sb
    .from('v_agenda_horizonte')
    .select('inicio, fin, minutos')
    .eq('origen', 'evento')
    // Lo que viene de Google: todo el día o marcado «disponible» no ocupa.
    // La vista ya lo decidió en `ocupa`; aquí no se repite la regla.
    .eq('ocupa', true)
    .gte('fin', new Date().toISOString());
  if (error) throw new Error(`No pude leer los compromisos: ${error.message}`);

  return (data ?? []).map((f: Record<string, unknown>) => ({
    inicio: f.inicio as string,
    fin: f.fin as string,
    task_id: null,
    cuenta_en_tope: false,
  }));
}

/* ═══════════════ Avisos ═══════════════ */

/**
 * Mantiene al día los avisos de cada fecha. Es idempotente: se puede llamar
 * tantas veces como haga falta.
 *
 * OJO CON EL ORDEN si se llama desde send-reminders: tiene que ir DESPUÉS de
 * vaciar la cola. Esto borra los pendientes y solo reinserta instantes
 * futuros, así que un aviso de las 07:00 que el cron recoge a las 07:05 sería
 * borrado justo antes de enviarse, y desaparecería en silencio.
 */
export async function sincronizarAvisosDeEventos(
  sb: SupabaseClient,
  ajustes?: AjustesAviso,
): Promise<number> {
  const cfg = ajustes ?? await leerAjustes(sb);
  const eventos = await leerEventosActivos(sb);

  const ahora = new Date();
  const hoy = fechaLocal(ahora, cfg.timezone);
  const filas: Record<string, unknown>[] = [];

  for (const e of eventos) {
    const o = proximaOcurrencia(e, hoy);
    if (!o) continue;
    if (diasEntre(hoy, o.dia) > HORIZONTE_AVISOS_DIAS) continue;

    for (const aviso of instantesDeAviso(o, cfg, ahora)) {
      filas.push({
        event_id: e.id,
        tipo: aviso.tipo,
        enviar_en: aviso.enviar_en,
        mensaje: redactarAviso(aviso, o, cfg.timezone),
      });
    }
  }

  // Borrar y reinsertar en vez de upsert, igual que en plan-service.ts: los
  // índices únicos son parciales y ON CONFLICT no los puede referenciar por
  // nombre de columna.
  await sb
    .from('reminders')
    .delete()
    .not('event_id', 'is', null)
    .in('tipo', TIPOS_AVISO)
    .eq('estado', 'pendiente');

  if (!filas.length) return 0;

  const { error } = await sb.from('reminders').insert(filas);
  if (error) {
    console.warn('[avisos de eventos]', error.message);
    return 0;
  }
  return filas.length;
}
