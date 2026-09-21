/**
 * Rachel Móvil · cliente de Supabase
 *
 * Diferencia con la web: allí el cliente se cargaba desde un CDN con un
 * `import()` dinámico, porque no había paso de compilación. Aquí es una
 * dependencia normal, así que se importa y ya.
 *
 * Sin sesión de usuario: todo el acceso va con la `anon key` y las políticas
 * RLS abiertas (modo de usuario único). Al no persistir sesión no hace falta
 * AsyncStorage ni ningún polyfill de almacenamiento.
 */

import { createClient } from '@supabase/supabase-js';
import { CONFIG, HAY_BACKEND } from '../config';

export const sb = HAY_BACKEND
  ? createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    })
  : null;

/** Cabeceras para llamar a las Edge Functions a mano (fetch directo). */
export function cabeceras() {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${CONFIG.supabaseAnonKey}`,
    apikey: CONFIG.supabaseAnonKey,
  };
}
