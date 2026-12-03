/**
 * Rachel · compromisos del calendario, para el planificador
 *
 * Los avisos de fechas y compromisos ya no salen de aquí: viven en Google
 * Calendar y es Google quien los manda. Lo único que queda es leer qué rato
 * está ocupado.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Ocupado } from './planner.ts';

/**
 * Los compromisos con hora, como espacio que el planificador no puede tocar.
 *
 * Se lee de `v_agenda_horizonte` en vez de expandir la repetición otra vez en
 * TypeScript: la vista ya trae las ocurrencias del espejo de Google Calendar
 * (`gcal_ocurrencias`), con las series expandidas por Google.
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
