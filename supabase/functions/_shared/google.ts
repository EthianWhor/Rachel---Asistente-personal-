/**
 * Rachel · cliente de Google Calendar
 *
 * La única puerta a la red de Google. Todo lo que se puede decidir sin red
 * (mapear eventos, armar reglas de repetición, avisos) vive en `gcal.ts`, que
 * es puro y se prueba con `node --test`.
 *
 * Se habla con la API REST por `fetch`, sin SDK: el de Google pesa varios MB y
 * de él solo harían falta seis llamadas.
 *
 * Rachel actúa CON LA CUENTA DE ETHIAN (OAuth con refresh token), no con una
 * cuenta de servicio: en Google las notificaciones de un evento son de quien
 * lo crea, y las que importan son las de Ethian.
 */

const URL_TOKEN = 'https://oauth2.googleapis.com/token';

/** El permiso de Google ya no sirve: revocado, caducado o mal copiado. */
export class ErrorGoogleAuth extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorGoogleAuth';
  }
}

function secreto(nombre: string): string {
  const v = Deno.env.get(nombre)?.trim();
  if (!v) throw new ErrorGoogleAuth(`Falta ${nombre}. Ver docs/SETUP.md.`);
  return v;
}

/* El access token dura una hora. Se guarda en memoria del proceso: una Edge
   Function caliente atiende varias peticiones seguidas, y pedir uno nuevo en
   cada llamada sería una ida y vuelta a Google sin motivo. */
let cache: { token: string; vence: number } | null = null;

/** Margen antes del vencimiento real, para no usar un token que muere en vuelo. */
const MARGEN_MS = 60_000;

export async function obtenerAccessToken(): Promise<string> {
  if (cache && Date.now() < cache.vence) return cache.token;

  const r = await fetch(URL_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: secreto('GOOGLE_CLIENT_ID'),
      client_secret: secreto('GOOGLE_CLIENT_SECRET'),
      refresh_token: secreto('GOOGLE_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  });

  const datos = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok) {
    // `invalid_grant` = el refresh token ya no vale. Es el único error que
    // pide a Ethian volver a autorizar; el resto puede ser pasajero.
    if (datos.error === 'invalid_grant' || r.status === 401) {
      throw new ErrorGoogleAuth(`Google rechazó el permiso: ${datos.error_description ?? datos.error}`);
    }
    throw new Error(`Google token: HTTP ${r.status} ${datos.error ?? ''}`.trim());
  }

  const token = String(datos.access_token);
  const segundos = Number(datos.expires_in ?? 3600);
  cache = { token, vence: Date.now() + segundos * 1000 - MARGEN_MS };
  return token;
}
