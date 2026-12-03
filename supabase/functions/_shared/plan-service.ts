/**
 * Rachel · orquestación del plan
 *
 * Une el planificador puro con la base de datos. Lo usan tanto `rachel-plan`
 * como la herramienta `planificar` de `rachel-chat`, para que planificar por
 * voz y planificar por botón hagan exactamente lo mismo.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { planificar, resumirPlan, type Ajustes, type Resultado } from './planner.ts';
import {
  leerAjustes, leerOcupados, leerTareasPendientes,
} from './db.ts';
import { leerEventosOcupados } from './event-service.ts';
import { escapar } from './telegram.ts';

const MIN_ANTES_BLOQUE = 10;

/**
 * Recalcula el plan completo y deja las sugerencias en la base de datos.
 * Las sugerencias anteriores se borran: son propuestas, no historial.
 * Los bloques confirmados nunca se tocan.
 */
export async function generarPlan(sb: SupabaseClient): Promise<{
  resultado: Resultado;
  ajustes: Ajustes;
  resumen: string;
}> {
  const [ajustes, tareas, ocupados, compromisos] = await Promise.all([
    leerAjustes(sb),
    leerTareasPendientes(sb),
    leerOcupados(sb),
    leerEventosOcupados(sb),
  ]);

  const resultado = planificar({
    // Las clases ya no viven en `fixed_blocks`: están en Google Calendar y
    // llegan como ocurrencias en `compromisos`. Pasarlas también aquí las
    // contaría dos veces.
    tareas, bloquesFijos: [], ajustes,
    // Dos fuentes, un mismo significado: espacio que no se puede tocar. Se unen
    // aquí y no dentro de leerOcupados() para que esa función siga diciendo la
    // verdad sobre lo que lee —scheduled_blocks— y no dos cosas a la vez.
    ocupados: [...ocupados, ...compromisos],
  });

  await sb.from('scheduled_blocks').delete().eq('estado', 'sugerido');

  if (resultado.sugerencias.length) {
    const { error } = await sb.from('scheduled_blocks').insert(
      resultado.sugerencias.map((s) => ({
        task_id: s.task_id,
        inicio: s.inicio,
        fin: s.fin,
        estado: 'sugerido',
        generado_por: 'rachel',
      })),
    );
    if (error) throw new Error(`No pude guardar el plan: ${error.message}`);
  }

  return { resultado, ajustes, resumen: resumirPlan(resultado, ajustes) };
}

/**
 * Acepta las sugerencias y genera sus recordatorios.
 * Solo los bloques confirmados producen avisos: si Ethian no aceptó el plan,
 * Rachel no le escribe.
 */
export async function confirmarPlan(sb: SupabaseClient): Promise<{
  confirmados: number;
  recordatorios: number;
}> {
  const { data: bloques, error } = await sb
    .from('scheduled_blocks')
    .update({ estado: 'confirmado' })
    .eq('estado', 'sugerido')
    .select('id, inicio, fin, task_id, tasks(titulo)');

  if (error) throw new Error(`No pude confirmar el plan: ${error.message}`);
  if (!bloques?.length) return { confirmados: 0, recordatorios: 0 };

  const ids = bloques.map((b) => b.id);
  // Borrar y reinsertar en vez de upsert: los índices únicos son parciales y
  // ON CONFLICT no los puede referenciar por nombre de columna.
  await sb.from('reminders').delete().in('scheduled_block_id', ids).eq('estado', 'pendiente');

  const filas = bloques
    .map((b) => {
      const aviso = new Date(new Date(b.inicio).getTime() - MIN_ANTES_BLOQUE * 60_000);
      if (aviso.getTime() < Date.now()) return null;   // ya no da tiempo
      const titulo = (b.tasks as { titulo?: string } | null)?.titulo ?? 'tu bloque';
      return {
        task_id: b.task_id,
        scheduled_block_id: b.id,
        tipo: 'bloque',
        enviar_en: aviso.toISOString(),
        mensaje: `⏱ En ${MIN_ANTES_BLOQUE} minutos: <b>${escapar(titulo)}</b>`,
      };
    })
    .filter(Boolean);

  if (filas.length) {
    const { error: e2 } = await sb.from('reminders').insert(filas);
    if (e2) console.warn('[reminders]', e2.message);
  }

  await sincronizarAvisosDeFechaLimite(sb);

  return { confirmados: bloques.length, recordatorios: filas.length };
}

/**
 * Mantiene al día los avisos de 24 h y 2 h antes de cada fecha límite.
 * Es idempotente: se puede llamar tantas veces como haga falta.
 */
export async function sincronizarAvisosDeFechaLimite(sb: SupabaseClient) {
  const { data: tareas } = await sb
    .from('tasks')
    .select('id, titulo, fecha_limite')
    .in('estado', ['pendiente', 'en_progreso'])
    .not('fecha_limite', 'is', null)
    .gte('fecha_limite', new Date().toISOString());

  if (!tareas?.length) return;

  const ids = tareas.map((t) => t.id);
  await sb
    .from('reminders')
    .delete()
    .in('task_id', ids)
    .in('tipo', ['deadline_24h', 'deadline_2h'])
    .eq('estado', 'pendiente');

  const ahora = Date.now();
  const filas: Record<string, unknown>[] = [];

  for (const t of tareas) {
    const limite = new Date(t.fecha_limite as string).getTime();
    for (const [tipo, horas] of [['deadline_24h', 24], ['deadline_2h', 2]] as const) {
      const cuando = limite - horas * 3_600_000;
      if (cuando <= ahora) continue;
      filas.push({
        task_id: t.id,
        tipo,
        enviar_en: new Date(cuando).toISOString(),
        // Escapado: una tarea titulada «Redes & Cía <final>» rompía el HTML de
        // Telegram y el envío fallaba tres veces antes de quedar en 'fallido'.
        mensaje: horas === 24
          ? `📌 Mañana vence <b>${escapar(t.titulo)}</b>.`
          : `🔥 En 2 horas vence <b>${escapar(t.titulo)}</b>.`,
      });
    }
  }

  if (filas.length) {
    const { error } = await sb.from('reminders').insert(filas);
    if (error) console.warn('[avisos fecha límite]', error.message);
  }
}
