/**
 * Borra los turnos que dejaron las pruebas de esta sesión. Desechable.
 *
 * Hace falta porque una respuesta equivocada no se queda quieta: `conversar()`
 * recibe los últimos seis turnos, y el modelo copia lo que ya dijo antes de
 * volver a consultar la herramienta. Una respuesta mala guardada se repite
 * sola, aunque el dato de origen ya esté arreglado.
 */

import { admin } from '../supabase/functions/_shared/db.ts';

const sb = admin();
const desde = new Date(Date.now() - 2 * 3600_000).toISOString();

const { data } = await sb
  .from('conversations')
  .select('id, rol, contenido')
  .gte('created_at', desde)
  .order('created_at');

console.log(`\nTurnos de las últimas 2 horas: ${data?.length ?? 0}`);
for (const t of data ?? []) console.log(`  [${t.rol}] ${t.contenido.slice(0, 70)}`);

const { error, count } = await sb
  .from('conversations')
  .delete({ count: 'exact' })
  .gte('created_at', desde);

console.log(error ? `\nError: ${error.message}` : `\nBorrados ${count} turnos de prueba.`);

const { count: quedan } = await sb
  .from('conversations').select('id', { count: 'exact', head: true });
console.log(`Quedan ${quedan} turnos en el historial.\n`);
