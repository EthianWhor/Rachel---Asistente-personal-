/**
 * Rachel · acceso a datos desde las Edge Functions
 *
 * Usa la service_role key, que salta las políticas RLS. Es correcto aquí
 * porque este código corre en el servidor de Supabase y nunca llega al
 * cliente — por eso mismo la clave jamás debe salir de este lado.
 */

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Ajustes, BloqueFijo, Ocupado, Tarea } from './planner.ts';
import type { FilaAgenda, FilaCarga } from './agenda-visual.ts';

export function admin(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL');
  const clave = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !clave) {
    throw new Error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en el entorno.');
  }
  return createClient(url, clave, { auth: { persistSession: false } });
}

/* ═══════════════ HTTP ═══════════════ */

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

/** Responde al preflight de CORS. Devuelve null si no era un OPTIONS. */
export const preflight = (req: Request) =>
  req.method === 'OPTIONS' ? new Response('ok', { headers: CORS }) : null;

/* ═══════════════ Lecturas compartidas ═══════════════ */

export async function leerAjustes(sb: SupabaseClient): Promise<Ajustes & {
  telegram_chat_id: number | null;
  nombre: string;
  hora_resumen_diario: string;
}> {
  const { data, error } = await sb.from('settings').select('*').single();
  if (error) throw new Error(`No pude leer settings: ${error.message}`);
  return data;
}

/**
 * Los nombres de las categorías de gasto e ingreso.
 *
 * Se leen en vez de fijarlos en código porque van dentro del `responseSchema`
 * con el que Gemini lee una factura: si mañana Ethian añade "Mascota", el
 * modelo puede usarla sin que haya que tocar nada. Una lista hardcodeada
 * obligaría a recordar dos sitios.
 */
export async function leerCategorias(sb: SupabaseClient): Promise<string[]> {
  const { data, error } = await sb.from('categories').select('nombre').order('nombre');
  if (error) throw new Error(`No pude leer las categorías: ${error.message}`);
  return (data ?? []).map((c) => c.nombre as string);
}

export async function leerTareasPendientes(sb: SupabaseClient): Promise<Tarea[]> {
  const { data, error } = await sb
    .from('tasks')
    .select('id, titulo, fecha_limite, no_antes_de, duracion_estimada_min, progreso_min, prioridad, peso_nota, contexts(nombre)')
    .in('estado', ['pendiente', 'en_progreso']);
  if (error) throw new Error(`No pude leer tareas: ${error.message}`);

  return (data ?? []).map((t: Record<string, unknown>) => ({
    id: t.id as string,
    titulo: t.titulo as string,
    contexto: (t.contexts as { nombre?: string } | null)?.nombre ?? null,
    fecha_limite: t.fecha_limite as string | null,
    no_antes_de: t.no_antes_de as string | null,
    duracion_estimada_min: t.duracion_estimada_min as number,
    progreso_min: t.progreso_min as number,
    prioridad: t.prioridad as number,
    peso_nota: t.peso_nota as number | null,
  }));
}

export async function leerBloquesFijos(sb: SupabaseClient): Promise<BloqueFijo[]> {
  const { data, error } = await sb
    .from('fixed_blocks')
    .select('dia_semana, hora_inicio, hora_fin, valido_desde, valido_hasta, contexts!inner(activo)')
    .eq('contexts.activo', true);
  if (error) throw new Error(`No pude leer horarios fijos: ${error.message}`);
  return (data ?? []) as unknown as BloqueFijo[];
}

/**
 * Bloques ya confirmados: espacio que el planificador no puede tocar.
 *
 * Se trae `task_id` porque el planificador necesita saber no solo que el hueco
 * está tomado, sino de qué tarea, para descontarle esos minutos y no volver a
 * agendársela entera.
 */
export async function leerOcupados(sb: SupabaseClient): Promise<Ocupado[]> {
  const { data, error } = await sb
    .from('scheduled_blocks')
    .select('inicio, fin, task_id')
    .eq('estado', 'confirmado')
    .gte('fin', new Date().toISOString());
  if (error) throw new Error(`No pude leer la agenda: ${error.message}`);
  return (data ?? []) as Ocupado[];
}

/* ═══════════════ Agenda para dibujar ═══════════════ */

/**
 * La agenda de UN día del horizonte, clases y bloques de trabajo juntos.
 *
 * Lee de `v_agenda_horizonte` y no de `v_agenda_hoy` porque el horario que se
 * dibuja en Telegram se puede navegar hacia adelante y hacia atrás.
 */
export async function leerAgendaDeDia(
  sb: SupabaseClient,
  dia: string,
): Promise<FilaAgenda[]> {
  const { data, error } = await sb
    .from('v_agenda_horizonte')
    .select('origen, titulo, contexto, inicio, fin, estado, minutos')
    .eq('dia', dia)
    .order('inicio');
  if (error) throw new Error(`No pude leer la agenda: ${error.message}`);
  return (data ?? []) as FilaAgenda[];
}

export async function leerCargaSemanal(sb: SupabaseClient): Promise<FilaCarga[]> {
  const { data, error } = await sb
    .from('v_carga_semanal')
    .select('dia, horas_agendadas, horas_fijas, horas_max_por_dia, es_hoy, sobrecargado')
    .order('dia');
  if (error) throw new Error(`No pude leer la carga: ${error.message}`);
  return (data ?? []) as FilaCarga[];
}

/* ═══════════════ Memoria de la conversación ═══════════════ */

export async function guardarTurno(
  sb: SupabaseClient,
  rol: 'user' | 'assistant',
  contenido: string,
  origen: 'web' | 'telegram',
) {
  const { error } = await sb.from('conversations').insert({ rol, contenido, origen });
  if (error) console.warn('[conversations]', error.message);
}

export async function leerHistorial(sb: SupabaseClient, limite = 12) {
  const { data } = await sb
    .from('conversations')
    .select('rol, contenido')
    .order('created_at', { ascending: false })
    .limit(limite);
  return (data ?? []).reverse() as { rol: 'user' | 'assistant'; contenido: string }[];
}
