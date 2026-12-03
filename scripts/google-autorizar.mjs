/**
 * Rachel · autorizar Google Calendar (se corre UNA vez, en tu PC)
 *
 *   node --env-file=.env.local scripts/google-autorizar.mjs
 *
 * Necesita GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET en `.env.local` (cliente
 * OAuth de tipo «App de escritorio»; ver docs/SETUP.md). Abre el navegador,
 * aceptas con tu cuenta de Google, y guarda el GOOGLE_REFRESH_TOKEN en
 * `.env.local` (luego se carga con `supabase secrets set`).
 *
 * El servidor escucha solo en 127.0.0.1 y se apaga al recibir la respuesta.
 */

import { createServer } from 'node:http';
import { exec } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const PUERTO = 53682;
const REDIRECT = `http://127.0.0.1:${PUERTO}`;
const PERMISOS = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
];

const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error('Faltan GOOGLE_CLIENT_ID y/o GOOGLE_CLIENT_SECRET en .env.local');
  process.exit(1);
}

// `state` evita que otra pestaña inyecte un código que no pediste.
const state = crypto.randomUUID();

const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId,
  redirect_uri: REDIRECT,
  response_type: 'code',
  scope: PERMISOS.join(' '),
  // offline + consent: sin estos dos, Google no devuelve refresh token.
  access_type: 'offline',
  prompt: 'consent',
  state,
});

const servidor = createServer(async (req, res) => {
  const q = new URL(req.url ?? '/', REDIRECT).searchParams;
  if (!q.has('code') && !q.has('error')) { res.writeHead(404).end(); return; }

  const terminar = (texto, codigo = 0) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(texto);
    servidor.close();
    if (codigo) process.exitCode = codigo;
  };

  if (q.get('state') !== state) return terminar('Respuesta inesperada (state). Vuelve a correr el script.', 1);
  if (q.get('error')) return terminar(`Google dijo: ${q.get('error')}`, 1);

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: q.get('code'),
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: REDIRECT,
      grant_type: 'authorization_code',
    }),
  });
  const datos = await r.json();
  if (!r.ok || !datos.refresh_token) {
    console.error('No llegó el refresh token:', datos.error ?? datos);
    return terminar('No se pudo obtener el permiso. Mira la terminal.', 1);
  }

  // Se escribe en .env.local en vez de imprimirse: un token en pantalla
  // acaba copiado en chats, capturas e historiales de terminal.
  const archivo = '.env.local';
  if (existsSync(archivo)) {
    const linea = `GOOGLE_REFRESH_TOKEN=${datos.refresh_token}`;
    const antes = readFileSync(archivo, 'utf8');
    const despues = /^GOOGLE_REFRESH_TOKEN=.*$/m.test(antes)
      ? antes.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, linea)
      : `${antes.trimEnd()}\n${linea}\n`;
    writeFileSync(archivo, despues);
    console.log(`\nListo: GOOGLE_REFRESH_TOKEN guardado en ${archivo}.`);
    // No `secrets set --env-file .env.local`: subiría también el token de la
    // CLI y la contraseña de la base a las Edge Functions.
    console.log('Cárgalo en Supabase junto con los otros secretos de Google (ver docs/SETUP.md).\n');
  } else {
    console.log('\nNo encontré .env.local. Guarda tú esta línea ahí:\n');
    console.log(`GOOGLE_REFRESH_TOKEN=${datos.refresh_token}\n`);
  }
  terminar('Listo, ya puedes cerrar esta pestaña y volver a la terminal.');
});

servidor.listen(PUERTO, '127.0.0.1', () => {
  console.log('Abriendo el navegador para autorizar a Rachel en tu Google Calendar…');
  console.log(`Si no se abre solo, pega esta dirección:\n\n${url}\n`);
  const abrir = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(abrir);
});
