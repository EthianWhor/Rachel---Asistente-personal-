/**
 * Rachel Móvil · escrituras directas
 *
 * Solo dos operaciones van directas a Postgres; el resto pasa por Edge
 * Functions.
 *
 * Aceptar un plan NO se hace con un UPDATE desde aquí, aunque técnicamente se
 * podría: además de confirmar los bloques hay que generar los recordatorios, y
 * eso vive en `rachel-plan`. Si se hiciera a mano, los bloques quedarían
 * confirmados y Ethian no recibiría ni un aviso.
 */

import { sb } from './supabase';

/** Marca una tarea como hecha. Los triggers de la base limpian lo demás. */
export async function completarTarea(id) {
  if (!sb) throw new Error('Sin backend configurado.');
  const { data, error } = await sb
    .from('tasks')
    .update({ estado: 'hecha' })
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}

/** Borra las propuestas sin aceptar. Devuelve cuántas cayeron. */
export async function descartarSugerencias() {
  if (!sb) throw new Error('Sin backend configurado.');
  const { data, error } = await sb
    .from('scheduled_blocks')
    .delete()
    .eq('estado', 'sugerido')
    .select('id');
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}
