/**
 * Rachel · puente Deno → Node
 *
 * El backend local ejecuta los MISMOS archivos de `supabase/functions/_shared/`
 * que corren en las Edge Functions. Ese código pide sus secretos con
 * `Deno.env.get()`, que en Node no existe.
 *
 * En vez de tocar seis líneas repartidas por `db.ts`, `gemini.ts` y
 * `telegram.ts` —y quedarnos con un `_shared/` que ya no es el de Supabase—
 * se define aquí el mínimo de la API de Deno que ese código usa. Así los
 * archivos compartidos siguen siendo idénticos en los dos runtimes.
 *
 * Se carga con `node --import ./src/compat/deno.ts`, que garantiza que esto
 * corre ANTES de que se evalúe cualquier otro módulo. Si se importara desde
 * `main.ts` no serviría: los imports se resuelven antes que el cuerpo.
 */

const env = {
  get: (clave: string): string | undefined => process.env[clave],
  has: (clave: string): boolean => clave in process.env,
  set: (clave: string, valor: string): void => {
    process.env[clave] = valor;
  },
  toObject: (): Record<string, string> => ({ ...process.env } as Record<string, string>),
};

// `??=` y no asignación directa: si algún día esto corriera bajo Deno de
// verdad, sobrescribir su API nativa sería mucho peor que no hacer nada.
(globalThis as Record<string, unknown>).Deno ??= { env };
