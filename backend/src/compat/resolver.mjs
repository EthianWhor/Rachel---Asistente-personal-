/**
 * Rachel · resolución de paquetes para el código compartido
 *
 * Node busca un paquete como `@supabase/supabase-js` subiendo por el árbol de
 * carpetas DESDE EL ARCHIVO QUE LO IMPORTA. Y quien lo importa es
 * `supabase/functions/_shared/db.ts`, que vive fuera de `backend/` y por tanto
 * nunca ve su `node_modules`.
 *
 * Las salidas fáciles tenían peaje:
 *   · `node_modules` en la raíz del proyecto → Vercel encontraría un
 *     package.json y dejaría de tratar el sitio como estático.
 *   · `node_modules` dentro de `supabase/` → se lo comería el bundler del CLI
 *     al desplegar las Edge Functions.
 *
 * Así que la resolución se hace explícita: este hook intercepta los
 * especificadores del mapa y los apunta al paquete que ya está instalado en
 * `backend/node_modules`. Todo el arreglo vive aquí dentro; ni la raíz del
 * proyecto ni `supabase/` se enteran.
 *
 * Va en .mjs a propósito: los hooks de resolución corren en un hilo aparte y
 * no es terreno donde convenga depender del borrado de tipos.
 */

let mapa = {};

/** Recibe el mapa ya resuelto desde el hilo principal. */
export function initialize(datos) {
  mapa = datos ?? {};
}

export function resolve(especificador, contexto, siguiente) {
  const destino = mapa[especificador];
  if (destino) return { url: destino, shortCircuit: true };
  return siguiente(especificador, contexto);
}
