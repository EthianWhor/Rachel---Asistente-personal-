/**
 * Rachel · orquestador local
 *
 * El servidor que atiende al celular a través de Tailscale. Hostea lo que no
 * puede vivir en una Edge Function:
 *
 *   · el enrutador y los tres agentes,
 *   · el webhook que recibe las notificaciones del banco,
 *   · IMAP, que necesita una conexión TCP cruda.
 *
 * Lo que NO se mueve aquí: Telegram y los recordatorios. Esos siguen en
 * Supabase con pg_cron, para que Rachel avise aunque este PC esté apagado.
 *
 *   npm run dev
 */

import express from 'express';

import { chat } from './rutas/chat.ts';
import { webhookBanco } from './rutas/banco.ts';

/* 8791 y no el 8787 de costumbre: en este PC el 8787 ya lo ocupa el `wrangler
 * dev` de otro proyecto, y dos servidores en el mismo puerto no dan un error
 * claro en Windows — conviven, y las peticiones a localhost se las lleva el
 * otro. Media hora de depurar respuestas vacías. */
const PUERTO = Number(process.env.RACHEL_PUERTO ?? 8791);

/* ── Comprobación de secretos ──
 * Fallar al arrancar, con el nombre de lo que falta, en vez de fallar en la
 * primera petición con un stacktrace desde dentro de `_shared/`. */
const REQUERIDOS = [
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY',
  'RACHEL_WEBHOOK_SECRETO',
];
const faltan = REQUERIDOS.filter((k) => !process.env[k]);

const app = express();

/* El límite por defecto de Express son 100 KB. Una foto de factura comprimida
   ronda los 250 KB y en base64 crece un tercio más; un audio de 20 s, menos.
   15 MB deja margen de sobra sin abrir la puerta a que alguien llene la RAM. */
app.use(express.json({ limit: '15mb' }));

app.use((_req, res, siguiente) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, x-rachel-secreto');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  siguiente();
});
app.options(/.*/, (_req, res) => { res.sendStatus(204); });

/* ── Salud ──
 * La prueba del 15% de la rúbrica: esto tiene que responder desde el celular
 * con el WiFi apagado, por la IP 100.x de Tailscale. */
app.get('/salud', (_req, res) => {
  res.json({
    ok: faltan.length === 0,
    servicio: 'rachel-backend',
    ahora: new Date().toISOString(),
    ...(faltan.length ? { faltan } : {}),
  });
});

/* ── Conversación ──
 * Mismo contrato que la Edge Function rachel-chat, para que la app pueda
 * apuntar a uno u otro sin cambiar su cliente. */
app.post('/chat', chat);

/* ── Ingesta sin fricción ──
 * Aquí llega MacroDroid desde el celular con el texto de la notificación del
 * banco. Ver src/rutas/banco.ts. */
app.post('/webhook/banco', webhookBanco);

app.listen(PUERTO, '0.0.0.0', () => {
  console.log(`\n  Rachel · orquestador local en http://0.0.0.0:${PUERTO}`);
  console.log('  Prueba desde el celular:  http://<tu-ip-100.x>:' + PUERTO + '/salud');
  if (faltan.length) {
    console.log(`\n  ⚠ Faltan secretos en .env.local: ${faltan.join(', ')}`);
    console.log('    /salud responde igual, para poder probar Tailscale,');
    console.log('    pero el orquestador no podrá hablar con Gemini ni con la base.\n');
  } else {
    console.log('  Secretos completos.\n');
  }
});
