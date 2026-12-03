/**
 * Rachel · webhook de Telegram
 *
 * Entra todo lo que Ethian le escribe al bot y todo lo que pulsa en los
 * botones de los recordatorios.
 *
 * Regla de oro con Telegram: responder 200 SIEMPRE, incluso si algo falló por
 * dentro. Un error 500 hace que Telegram reintente el mismo update una y otra
 * vez, y acabas con mensajes duplicados.
 *
 * Registrar el webhook una sola vez (ver docs/SETUP.md):
 *   curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
 *     -d "url=https://<REF>.supabase.co/functions/v1/telegram-webhook" \
 *     -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
 */

import { conversar } from '../_shared/gemini.ts';
import { construirVista } from '../_shared/tools.ts';
import { componer, enrutar } from '../_shared/agentes.ts';
import { admin, guardarTurno, leerAjustes, leerHistorial } from '../_shared/db.ts';
import {
  editarMensaje, enviarMensaje, escapar, mostrarEscribiendo, responderCallback,
  webhookAutentico,
} from '../_shared/telegram.ts';

/**
 * Siempre 200, pero con el detalle en el cuerpo.
 *
 * Telegram solo mira el código de estado —un 500 le haría reintentar el mismo
 * update en bucle y llegarían mensajes duplicados—, así que el cuerpo queda
 * libre para contar qué pasó. Sin esto, un fallo interno era completamente
 * invisible: la función devolvía "ok" y el mensaje simplemente no llegaba.
 */
const responder = (cuerpo: Record<string, unknown>) =>
  new Response(JSON.stringify(cuerpo), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('Solo POST', { status: 405 });

  if (!webhookAutentico(req)) {
    console.warn('[telegram] petición con secreto inválido');
    return new Response('no', { status: 401 });
  }

  let update: Record<string, any>;
  try {
    update = await req.json();
  } catch (e) {
    return responder({ ok: false, etapa: 'json', error: String(e) });
  }

  try {
    if (update.callback_query) {
      await manejarBoton(update.callback_query);
      return responder({ ok: true, tipo: 'callback_query' });
    }
    if (update.message?.text) {
      await manejarMensaje(update.message);
      return responder({ ok: true, tipo: 'message' });
    }
    return responder({ ok: true, tipo: 'ignorado' });
  } catch (e) {
    const err = e as Error;
    console.error('[telegram-webhook]', err);
    return responder({
      ok: false,
      etapa: update.callback_query ? 'callback_query' : 'message',
      error: err.message,
      stack: err.stack?.split('\n').slice(0, 4).join(' | '),
    });
  }
});

/* ═══════════════ Mensajes ═══════════════ */

async function manejarMensaje(msg: Record<string, any>) {
  const sb = admin();
  const chatId = msg.chat.id as number;
  const texto = (msg.text as string).trim();

  /* /start · así es como Rachel aprende a dónde escribirte */
  if (texto.startsWith('/start')) {
    await sb.from('settings').update({ telegram_chat_id: chatId }).eq('id', true);
    await enviarMensaje(
      chatId,
      'Hola Ethian, soy <b>Rachel</b>.\n\n' +
      'Ya sé dónde encontrarte. Te avisaré antes de cada bloque de trabajo y ' +
      'cuando algo esté por vencerse.\n\n' +
      'Escríbeme normal («tengo un parcial el jueves, me toma 5 horas») o usa:\n' +
      '/hoy · tu agenda de hoy\n' +
      '/semana · cómo viene la carga\n' +
      '/planificar · que te arme el plan\n' +
      '/pendientes · lo que falta\n' +
      '/fechas · tus fechas y compromisos',
    );
    return;
  }

  const ajustes = await leerAjustes(sb);

  // Si escribe desde otro chat, no le contestamos con sus datos.
  if (ajustes.telegram_chat_id && ajustes.telegram_chat_id !== chatId) {
    await enviarMensaje(chatId, 'Este bot es privado.');
    return;
  }

  /* Atajos que no gastan cuota de Gemini */
  const atajos: Record<string, string> = {
    '/hoy': '¿Qué tengo hoy?',
    '/semana': '¿Cómo viene mi carga esta semana?',
    '/carga': '¿Cómo viene mi carga esta semana?',
    '/pendientes': 'Lista mis tareas pendientes.',
    '/fechas': '¿Qué fechas y compromisos importantes se me vienen?',
    '/planificar': 'Planifica mi semana.',
    '/confirmar': 'Confirma el plan que propusiste.',
  };

  const comando = texto.split(/[\s@]/)[0].toLowerCase();
  const paraGemini = atajos[comando] ??
    (texto.startsWith('/nueva ') ? texto.slice(7) : texto);

  if (paraGemini.startsWith('/')) {
    await enviarMensaje(chatId, 'No conozco ese comando. Escríbeme normal y te entiendo.');
    return;
  }

  /* Telegram enruta igual que la app. Es lo que permite mandarle «gasté 30
     mil en el almuerzo» desde la calle, con el portátil apagado: el agente
     financiero vive en `_shared/` justamente para esto. */
  const dejarDeEscribir = mostrarEscribiendo(chatId);
  let salida: Awaited<ReturnType<typeof conversar>>;
  try {
    const ruta = await enrutar(paraGemini);
    const { sistema, herramientas, maxRondas } = componer({
      sb,
      ajustes,
      agentes: ruta.agentes,
      canal: 'telegram',
      origen: 'telegram',
    });

    salida = await conversar({
      sistema,
      historial: await leerHistorial(sb, 6),
      mensaje: paraGemini,
      herramientas,
      maxRondas,
    });
  } finally {
    dejarDeEscribir();
  }

  await guardarTurno(sb, 'user', texto, 'telegram');
  await guardarTurno(sb, 'assistant', salida.texto, 'telegram');

  // Si acabó de proponer un plan, ofrecer aceptarlo de un toque.
  const propuso = salida.acciones.some((a) => a.nombre === 'planificar');

  await enviarMensaje(
    chatId,
    escapar(salida.texto),
    propuso ? [[{ texto: '✅ Aceptar plan', dato: 'plan:confirmar' },
                { texto: '✖ Descartar', dato: 'plan:descartar' }]] : undefined,
  );
}

/* ═══════════════ Botones ═══════════════ */

/**
 * Reescribe el mensaje de una propuesta con su estado al pie y SIN botones.
 *
 * Quitar los botones es la mitad del arreglo: un ✅ que ya no está no se
 * puede pulsar dos veces. El texto original llega sin formato (Telegram no
 * devuelve el HTML), así que se escapa y se pierde la negrita: es preferible
 * a que el mensaje cambie de contenido.
 *
 * Nunca lanza: si la edición falla, el trabajo sigue y el resultado llega
 * igual en el mensaje nuevo.
 */
async function marcarPropuesta(cb: Record<string, any>, estado: string): Promise<void> {
  const chatId = cb.message?.chat?.id as number | undefined;
  const messageId = cb.message?.message_id as number | undefined;
  if (!chatId || !messageId) return;
  const original = String(cb.message?.text ?? '').trim();
  try {
    await editarMensaje(chatId, messageId, `${escapar(original)}\n\n<b>${estado}</b>`);
  } catch (e) {
    console.warn('[telegram] no pude marcar la propuesta:', String(e));
  }
}

async function manejarBoton(cb: Record<string, any>) {
  const sb = admin();
  const chatId = cb.message?.chat?.id as number;
  const dato = (cb.data ?? '') as string;
  const [accion, id] = dato.split(':');

  /* ── Navegación del horario ──
   *
   * Sale por aquí y no por el switch porque los demás botones acaban mandando
   * un mensaje de confirmación, y aquí eso llenaría el chat de rejillas: pasar
   * del jueves al viernes tiene que reescribir el mensaje que ya está, no
   * añadir otro. */
  if (accion === 'ag') {
    // Primero se quita el relojito del botón: si la edición falla, Ethian no
    // se queda mirando un botón que parece colgado.
    await responderCallback(cb.id);

    const ajustes = await leerAjustes(sb);
    const vista = await construirVista(sb, ajustes.timezone, id);
    const messageId = cb.message?.message_id as number | undefined;

    if (chatId && messageId) {
      try {
        await editarMensaje(chatId, messageId, vista.texto, vista.botones);
      } catch (e) {
        // Volver a pulsar el día que ya se está viendo devuelve
        // "message is not modified". No es un fallo: ya se ve lo pedido.
        if (!String(e).includes('not modified')) throw e;
      }
    }
    return;
  }

  let aviso = 'Listo';

  switch (accion) {
    /* ── Recordatorio de bloque ── */
    case 'hecho': {
      const { error } = await sb.from('tasks').update({ estado: 'hecha' }).eq('id', id);
      aviso = error ? 'No pude marcarla' : '✅ Marcada como hecha';
      break;
    }

    case 'mas': {   // posponer una hora desde ahora
      const { error } = await sb.from('reminders').update({
        enviar_en: new Date(Date.now() + 3_600_000).toISOString(),
        estado: 'pendiente',
      }).eq('id', id);
      aviso = error ? 'No pude posponerlo' : '⏰ Te aviso en una hora';
      break;
    }

    case 'man': {   // mover a mañana a la misma hora
      const { data: r } = await sb
        .from('reminders').select('enviar_en').eq('id', id).maybeSingle();
      if (!r) { aviso = 'Ese recordatorio ya no existe'; break; }

      await sb.from('reminders').update({
        enviar_en: new Date(new Date(r.enviar_en).getTime() + 86_400_000).toISOString(),
        estado: 'pendiente',
      }).eq('id', id);
      aviso = '⏭ Movido a mañana';
      break;
    }

    /* ── Aceptar o descartar un plan ── */
    case 'plan': {
      const { confirmarPlan } = await import('../_shared/plan-service.ts');
      if (id === 'confirmar') {
        const r = await confirmarPlan(sb);
        aviso = `✅ ${r.confirmados} bloques confirmados`;
      } else {
        const { data } = await sb.from('scheduled_blocks').delete()
          .eq('estado', 'sugerido').select('id');
        aviso = `Descarté ${data?.length ?? 0} propuestas`;
      }
      break;
    }

    /* ── Propuestas sobre Google Calendar (cerrar series, borrar) ── */
    case 'gp': {
      // Google tarda varios segundos con muchas series. Antes, en ese rato el
      // mensaje seguía igual, con los botones vivos, y daban ganas de volver
      // a pulsar para ver si había funcionado. Ahora lo primero es decir
      // «ya me encargo» EN el mismo mensaje y quitarle los botones.
      await responderCallback(cb.id);
      await marcarPropuesta(cb, '⏳ Listo, ya me encargo…');

      const { aplicarPropuesta } = await import('../_shared/gcal-service.ts');
      const texto = await aplicarPropuesta(sb, id);

      const bien = texto.startsWith('✅') || texto.startsWith('🗑');
      await marcarPropuesta(cb, bien ? '✅ Hecho' : texto.startsWith('Eso ya') ? '✅ Ya estaba hecho' : '⚠️ No se pudo');
      // El resultado va en un mensaje nuevo: una edición no suena, y Ethian
      // tiene que enterarse de que terminó aunque haya cerrado el chat.
      if (chatId) await enviarMensaje(chatId, escapar(texto));
      return;
    }

    case 'gx': {
      const { descartarPropuesta } = await import('../_shared/gcal-service.ts');
      aviso = await descartarPropuesta(sb, id);
      await marcarPropuesta(cb, '✖️ Cancelado, no toqué nada');
      await responderCallback(cb.id, aviso);
      return;
    }

    default:
      aviso = 'No entendí ese botón';
  }

  await responderCallback(cb.id, aviso);
  if (chatId) await enviarMensaje(chatId, aviso);
}
