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

import type { EventoGoogle } from './gcal.ts';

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

/* ═══════════════ Calendar API v3 ═══════════════ */

const API = 'https://www.googleapis.com/calendar/v3';

/** Una llamada a la API. 401 = permiso caído; el resto, error con el estado. */
async function llamar<T>(metodo: string, ruta: string, cuerpo?: unknown): Promise<T> {
  const token = await obtenerAccessToken();
  const r = await fetch(`${API}${ruta}`, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(cuerpo ? { 'Content-Type': 'application/json' } : {}),
    },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  if (r.status === 204) return undefined as T;
  const datos = await r.json().catch(() => ({})) as Record<string, any>;
  if (r.status === 401) throw new ErrorGoogleAuth(`Google: ${datos.error?.message ?? 'no autorizado'}`);
  if (!r.ok) throw new Error(`Google ${metodo} ${ruta.split('?')[0]}: HTTP ${r.status} ${datos.error?.message ?? ''}`.trim());
  return datos as T;
}

const cal = (id: string) => `/calendars/${encodeURIComponent(id)}`;

/** Recorre todas las páginas de un listado. */
async function paginar<T>(ruta: string, params: Record<string, string>): Promise<T[]> {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ ...params, ...(pageToken ? { pageToken } : {}) });
    const pag = await llamar<{ items?: T[]; nextPageToken?: string }>('GET', `${ruta}?${q}`);
    items.push(...(pag.items ?? []));
    pageToken = pag.nextPageToken;
  } while (pageToken);
  return items;
}

/** Los calendarios que Ethian tiene marcados como visibles. */
export async function listarCalendarios(): Promise<{ id: string; summary: string }[]> {
  const todos = await paginar<{ id: string; summary: string; selected?: boolean }>(
    '/users/me/calendarList', { maxResults: '250' });
  return todos.filter((c) => c.selected !== false).map(({ id, summary }) => ({ id, summary }));
}

/** Eventos de la ventana, con las series ya expandidas en ocurrencias. */
export function listarEventos(calendarId: string, desde: string, hasta: string): Promise<EventoGoogle[]> {
  return paginar<EventoGoogle>(`${cal(calendarId)}/events`, {
    singleEvents: 'true', orderBy: 'startTime',
    timeMin: desde, timeMax: hasta, maxResults: '2500',
  });
}

/** Las ocurrencias de una serie dentro de la ventana. */
export function listarInstancias(
  calendarId: string, eventId: string, desde: string, hasta: string,
): Promise<EventoGoogle[]> {
  return paginar<EventoGoogle>(`${cal(calendarId)}/events/${encodeURIComponent(eventId)}/instances`, {
    timeMin: desde, timeMax: hasta, maxResults: '2500',
  });
}

export function leerEvento(
  calendarId: string, eventId: string,
): Promise<EventoGoogle & { recurrence?: string[] }> {
  return llamar('GET', `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`);
}

export function crearEvento(calendarId: string, cuerpo: Record<string, unknown>): Promise<EventoGoogle> {
  return llamar('POST', `${cal(calendarId)}/events`, cuerpo);
}

/** PATCH: solo cambia los campos que se mandan. */
export function modificarEvento(
  calendarId: string, eventId: string, cambios: Record<string, unknown>,
): Promise<EventoGoogle> {
  return llamar('PATCH', `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, cambios);
}

export async function borrarEvento(calendarId: string, eventId: string): Promise<void> {
  await llamar('DELETE', `${cal(calendarId)}/events/${encodeURIComponent(eventId)}`);
}
