/**
 * Rachel · spike de compatibilidad Deno ↔ Node
 *
 * Responde a UNA pregunta, y por eso existe antes que el resto del backend:
 * ¿puede Node ejecutar los archivos de `supabase/functions/_shared/` tal cual,
 * sin copiarlos?
 *
 * Si la respuesta es no, el plan entero cambia: habría que duplicar las 1413
 * líneas de `tools.ts` y mantener dos versiones de las mismas reglas. Vale la
 * pena gastar veinte minutos en saberlo hoy y no el día de la entrega.
 *
 *   npm run spike
 */

import { promptSistema, crearHerramientas } from '../supabase/functions/_shared/tools.ts';
import { ErrorGemini, MODELOS } from '../supabase/functions/_shared/gemini.ts';
import { admin } from '../supabase/functions/_shared/db.ts';

let fallos = 0;

function comprobar(que: string, condicion: boolean, detalle = '') {
  const marca = condicion ? '  ok  ' : ' FALLA';
  console.log(`${marca}  ${que}${detalle ? `  ·  ${detalle}` : ''}`);
  if (!condicion) fallos += 1;
}

console.log('\n── Spike: ¿Node ejecuta el _shared/ de Deno? ──\n');

/* 1 · El shim de Deno.env responde */
comprobar(
  'globalThis.Deno.env existe',
  typeof (globalThis as Record<string, any>).Deno?.env?.get === 'function',
);

/* 2 · gemini.ts carga y su clase de error funciona sin parameter properties */
const err = new ErrorGemini('prueba', 429);
comprobar('ErrorGemini conserva el status', err.status === 429, `status=${err.status}`);
comprobar('MODELOS trae la cascada', MODELOS.length > 0, MODELOS.join(', '));

/* 3 · tools.ts carga: es el archivo grande y el que importa a todos los demás */
const prompt = promptSistema({
  nombre: 'Ethian',
  timezone: 'America/Bogota',
  horas_max_por_dia: 8,
});
comprobar('promptSistema() devuelve texto', prompt.length > 500, `${prompt.length} caracteres`);

/* 4 · Las herramientas se construyen. `sb` va como null: no se llama a ninguna,
       solo se comprueba que el array literal se arma y trae lo esperado. */
const herramientas = crearHerramientas(null as never, 'America/Bogota', 'web');
const nombres = herramientas.map((h) => h.nombre);
comprobar('crearHerramientas() arma el array', herramientas.length >= 15, `${herramientas.length} herramientas`);
comprobar(
  'las herramientas tienen la forma esperada',
  herramientas.every((h) => h.nombre && h.descripcion && h.parametros && typeof h.ejecutar === 'function'),
);
console.log(`\n        ${nombres.join(', ')}\n`);

/* 5 · db.ts resuelve @supabase/supabase-js desde node_modules */
try {
  admin();
  comprobar('admin() crea el cliente de Supabase', true, 'leyó las variables de .env.local');
} catch (e) {
  const msg = (e as Error).message;
  // Que falten las variables es un fallo de configuración, no de compatibilidad:
  // significa que el import SÍ resolvió.
  const soloFaltanSecretos = msg.includes('Faltan SUPABASE_URL');
  comprobar('admin() resuelve @supabase/supabase-js', soloFaltanSecretos, msg);
}

console.log(
  fallos === 0
    ? '\n✔ Node ejecuta el _shared/ de Deno sin copiarlo. El plan sigue en pie.\n'
    : `\n✖ ${fallos} comprobación(es) fallaron. Hay que revisar el plan antes de seguir.\n`,
);

process.exit(fallos === 0 ? 0 : 1);
