/**
 * Rachel Móvil · lectura de la agenda
 *
 * Se lee de las vistas, no de las tablas, porque la lógica de qué cuenta como
 * "hoy" o como "sobrecargado" vive en Postgres y no debe duplicarse en el
 * cliente.
 *
 * Si algo falla se devuelven listas vacías en vez de lanzar: una pantalla sin
 * datos es recuperable; una app que revienta al arrancar, no.
 */

import { sb } from './supabase';

async function leerVista(nombre, orden) {
  if (!sb) return [];
  const { data, error } = await sb.from(nombre).select('*').order(orden);
  if (error) {
    console.warn(`[rachel] ${nombre}:`, error.message);
    return [];
  }
  return data ?? [];
}

export const cargarAgendaHoy = () => leerVista('v_agenda_hoy', 'inicio');
export const cargarCargaSemanal = () => leerVista('v_carga_semanal', 'dia');
export const cargarRiesgos = () => leerVista('v_tareas_en_riesgo', 'holgura_min');

/** Las tres lecturas del HUD, en paralelo. */
export async function cargarTodo() {
  if (!sb) return { agenda: [], carga: [], riesgo: [], ok: false };
  try {
    const [agenda, carga, riesgo] = await Promise.all([
      cargarAgendaHoy(), cargarCargaSemanal(), cargarRiesgos(),
    ]);
    return { agenda, carga, riesgo, ok: true };
  } catch (e) {
    return { agenda: [], carga: [], riesgo: [], ok: false, error: e.message };
  }
}

/**
 * Los bloques que Rachel propone pero Ethian aún no ha aceptado.
 * Devuelve el resumen ya calculado: cuántos, cuántas horas y en cuántos días.
 */
export async function leerSugerencias() {
  if (!sb) return { ids: [], minutos: 0, dias: 0 };

  const { data, error } = await sb
    .from('scheduled_blocks')
    .select('id, inicio, fin')
    .eq('estado', 'sugerido')
    .order('inicio');

  if (error || !data) return { ids: [], minutos: 0, dias: 0 };

  let minutos = 0;
  const dias = new Set();
  for (const b of data) {
    minutos += (new Date(b.fin) - new Date(b.inicio)) / 60000;
    dias.add(b.inicio.slice(0, 10));
  }
  return { ids: data.map((b) => b.id), minutos, dias: dias.size };
}

/**
 * Se suscribe a los cambios que puede provocar cualquier otra vía: el bot de
 * Telegram, la web, o un trigger de la propia base. Devuelve la función para
 * darse de baja.
 *
 * En móvil el WebSocket se cae al suspender la app, así que esto NO es la
 * única forma de refrescar: quien lo llama mantiene además un intervalo.
 */
export function escucharCambios(alCambiar) {
  if (!sb) return () => {};
  const canal = sb
    .channel('rachel-movil')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, alCambiar)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'scheduled_blocks' }, alCambiar)
    // Sin esto, registrar una fecha por Telegram no refresca la app abierta.
    .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, alCambiar)
    .subscribe();
  return () => sb.removeChannel(canal);
}
