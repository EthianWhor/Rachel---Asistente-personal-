/**
 * Rachel · lo que tiene que pasar antes que nada
 *
 * Deja a Node en condiciones de ejecutar los archivos de
 * `supabase/functions/_shared/` sin copiarlos:
 *
 *   1. `deno.ts`     — da un `Deno.env` que responde como el de verdad.
 *   2. `resolver.mjs` — enseña a Node dónde está `@supabase/supabase-js`
 *                       cuando lo pide un archivo de fuera de `backend/`.
 *
 * Se carga con `node --import ./src/compat/arranque.ts`. Importarlo desde
 * `main.ts` no serviría: los imports de un módulo se resuelven ANTES de que su
 * cuerpo se ejecute, así que el parche llegaría tarde.
 */

import { register } from 'node:module';
import './deno.ts';

/* Los especificadores que `_shared/` pide y Node no entiende.
 *
 * Van con el prefijo `npm:` porque es lo que Deno resuelve de forma nativa, sin
 * import map ni configuración: probamos con un `deno.json` y el CLI de Supabase
 * ni siquiera lo sube al desplegar. Con `npm:` el lado de Deno funciona solo, y
 * el de Node lo arregla este mapa.
 *
 * La clave es el especificador tal como está escrito en el import; el valor,
 * la ruta real del paquete. `import.meta.resolve` corre aquí, dentro de
 * `backend/`, que es el único sitio desde donde se ve `node_modules`. */
const PAQUETES: Record<string, string> = {
  'npm:@supabase/supabase-js@2': '@supabase/supabase-js',
};

const mapa: Record<string, string> = {};
for (const [especificador, paquete] of Object.entries(PAQUETES)) {
  mapa[especificador] = import.meta.resolve(paquete);
}

register('./resolver.mjs', import.meta.url, { data: mapa });
