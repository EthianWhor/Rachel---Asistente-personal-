/**
 * Rachel · Telegram
 *
 * Se eligió Telegram y no WhatsApp por una razón concreta de costo: Meta cobra
 * por "plantilla de utilidad" cada mensaje proactivo fuera de la ventana de
 * 24 h, que es exactamente lo que es un recordatorio. La Bot API de Telegram
 * es gratis y sin límite práctico.
 */

const API = 'https://api.telegram.org/bot';

const token = () => {
  // .trim() no es paranoia: pegar el token en el panel de secretos arrastra
  // con facilidad un salto de linea, y eso convierte la URL en
  // bot<token>%0A/sendMessage, que Telegram responde con un 404 "Not Found"
  // dificil de atribuir.
  const t = Deno.env.get('TELEGRAM_BOT_TOKEN')?.trim();
  if (!t) throw new Error('Falta TELEGRAM_BOT_TOKEN. Ver docs/SETUP.md.');
  return t;
};

export interface Boton { texto: string; dato: string }

async function llamar(metodo: string, cuerpo: Record<string, unknown>) {
  const r = await fetch(`${API}${token()}/${metodo}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  const datos = await r.json();
  if (!datos.ok) {
    throw new Error(`Telegram ${metodo}: ${datos.description ?? r.status}`);
  }
  return datos.result;
}

/**
 * @param botones filas de botones; cada fila es un array de Boton.
 */
export function enviarMensaje(
  chatId: number | string,
  texto: string,
  botones?: Boton[][],
) {
  return llamar('sendMessage', {
    chat_id: chatId,
    text: texto,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(botones?.length
      ? {
        reply_markup: {
          inline_keyboard: botones.map((fila) =>
            fila.map((b) => ({ text: b.texto, callback_data: b.dato }))
          ),
        },
      }
      : {}),
  });
}

/**
 * Muestra «escribiendo…» en el chat hasta que se llame a la función que
 * devuelve. Telegram lo borra solo a los 5 s, así que se renueva cada 4.
 *
 * Una respuesta con herramientas tarda de 5 a 20 s; sin esto el chat se
 * queda quieto y no se sabe si Rachel recibió el mensaje.
 * Los fallos se ignoran: es un adorno, no puede tumbar la respuesta.
 */
export function mostrarEscribiendo(chatId: number | string): () => void {
  const enviar = () =>
    llamar('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
  enviar();
  const intervalo = setInterval(enviar, 4000);
  return () => clearInterval(intervalo);
}

/** Quita el "relojito" del botón. Si no se llama, el cliente parece colgado. */
export function responderCallback(id: string, texto?: string) {
  return llamar('answerCallbackQuery', {
    callback_query_id: id,
    ...(texto ? { text: texto, show_alert: false } : {}),
  });
}

/**
 * Reescribe un mensaje ya enviado.
 *
 * Acepta botones porque la navegación del horario los necesita: pasar del
 * jueves al viernes tiene que cambiar el mensaje en su sitio, no añadir uno
 * nuevo. Sin `reply_markup`, editar un mensaje con teclado lo dejaría con los
 * botones del día anterior.
 *
 * Se manda `reply_markup` siempre, con teclado vacío si no hay botones: si se
 * omitiera, Telegram conservaría el teclado viejo.
 */
export function editarMensaje(
  chatId: number | string,
  messageId: number,
  texto: string,
  botones?: Boton[][],
) {
  return llamar('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: texto,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: (botones ?? []).map((fila) =>
        fila.map((b) => ({ text: b.texto, callback_data: b.dato }))
      ),
    },
  });
}

/**
 * Valida que la petición venga de Telegram y no de cualquiera que descubra la
 * URL de la función. El secreto se fija al registrar el webhook.
 */
export function webhookAutentico(req: Request): boolean {
  const esperado = Deno.env.get('TELEGRAM_WEBHOOK_SECRET')?.trim();
  if (!esperado) return true;    // sin secreto configurado, no se valida
  return req.headers.get('x-telegram-bot-api-secret-token')?.trim() === esperado;
}

/** Telegram usa HTML limitado: hay que escapar estos tres caracteres. */
export const escapar = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
