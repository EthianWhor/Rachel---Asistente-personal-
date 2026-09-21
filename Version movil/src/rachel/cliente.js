/**
 * Rachel Móvil · cliente de las Edge Functions
 *
 * Dos cosas que conviene mirar antes de tocar esto:
 *
 *   · Envío de audio. En Expo Go no hay dictado nativo, así que la voz viaja
 *     como un archivo y Gemini la transcribe en el servidor. La respuesta trae
 *     `transcripcion` para poder enseñar en pantalla qué entendió.
 *
 *   · Timeout de verdad. Sin él, una petición colgada dejaría el orbe
 *     pensando para siempre. Aquí se corta y se dice.
 *
 * `preguntarARachel` NUNCA lanza: si el backend no contesta, responde el motor
 * de reglas local. Que Rachel diga algo aproximado es mejor que una pantalla
 * de error en mitad de una demo.
 */

import { CONFIG, HAY_BACKEND } from '../config';
import { cabeceras } from '../datos/supabase';

/** fetch con corte por tiempo. AbortSignal.timeout no existe en Hermes. */
async function fetchConTimeout(url, opciones, ms) {
  const control = new AbortController();
  const id = setTimeout(() => control.abort(), ms);
  try {
    return await fetch(url, { ...opciones, signal: control.signal });
  } finally {
    clearTimeout(id);
  }
}

function urlFuncion(nombre) {
  return `${CONFIG.supabaseUrl}/functions/v1/${nombre}`;
}

/**
 * A dónde se manda la conversación.
 *
 * Con `urlBackend` puesta se habla con el orquestador del PC de Ethian, por la
 * IP privada de Tailscale. Sin ella, con la Edge Function de siempre.
 *
 * Los dos entienden el mismo JSON, así que esto es un cambio de dirección y no
 * de protocolo. Y esa es justo la red de seguridad de la demo: si el portátil
 * se cae o la VPN se pierde, se borra una línea de config.js y Rachel sigue
 * funcionando desde la nube.
 */
function urlChat() {
  return CONFIG.urlBackend
    ? `${CONFIG.urlBackend.replace(/\/$/, '')}/chat`
    : urlFuncion('rachel-chat');
}

/**
 * Le habla a Rachel. Acepta texto, audio, una foto, o una combinación.
 *
 * @param {object} opts
 * @param {string} [opts.mensaje]  texto escrito
 * @param {{mimeType:string, datos:string}} [opts.audio]  audio en base64
 * @param {{mimeType:string, datos:string}} [opts.imagen] foto en base64
 * @param {object} [opts.contexto] datos actuales, para el motor local
 * @returns {Promise<{texto, acciones, alerta, transcripcion, enrutamiento, factura, local}>}
 */
export async function preguntarARachel({ mensaje, audio, imagen, contexto = {} } = {}) {
  if (!HAY_BACKEND) {
    return { ...responderLocal(mensaje ?? '', contexto), local: true };
  }

  try {
    const r = await fetchConTimeout(
      urlChat(),
      {
        method: 'POST',
        headers: cabeceras(),
        body: JSON.stringify({
          ...(mensaje ? { mensaje } : {}),
          ...(audio ? { audio } : {}),
          ...(imagen ? { imagen } : {}),
          origen: 'movil',
        }),
      },
      // Una foto tarda más: hay que subirla antes de que Gemini la lea.
      imagen ? CONFIG.msTimeoutFoto : CONFIG.msTimeoutChat,
    );

    if (!r.ok) {
      const detalle = await r.text().catch(() => '');
      console.warn('[rachel] rachel-chat', r.status, detalle.slice(0, 200));
      const local = responderLocal(mensaje ?? '', contexto);
      const prefijo = r.status === 429
        ? 'Se agotó la cuota de IA por hoy, sigo en modo básico. '
        : '';
      return { ...local, texto: prefijo + local.texto, local: true };
    }

    const datos = await r.json();
    return {
      texto: datos.texto ?? 'No supe qué responder.',
      acciones: datos.acciones ?? [],
      alerta: Boolean(datos.alerta),
      transcripcion: datos.transcripcion ?? null,
      // Qué agentes atendieron la frase. La pantalla lo enseña en gris.
      enrutamiento: datos.enrutamiento ?? null,
      // Lo que se leyó de una foto, para poder verlo antes de fiarse.
      factura: datos.factura ?? null,
      local: false,
    };
  } catch (e) {
    const corte = e.name === 'AbortError';
    const local = responderLocal(mensaje ?? '', contexto);
    return {
      ...local,
      texto: (corte ? 'Tardé demasiado. ' : 'Sin conexión. ') + local.texto,
      local: true,
    };
  }
}

/**
 * Planificador. A diferencia del chat, este SÍ lanza: si falla, hay que
 * decirlo, porque el usuario está esperando a que cambie algo en pantalla.
 */
export async function accionarPlan(accion = 'planificar') {
  if (!HAY_BACKEND) throw new Error('Sin backend configurado.');

  const r = await fetchConTimeout(
    urlFuncion('rachel-plan'),
    { method: 'POST', headers: cabeceras(), body: JSON.stringify({ accion }) },
    CONFIG.msTimeoutChat,
  );

  if (!r.ok) {
    const detalle = await r.text().catch(() => '');
    throw new Error(`El planificador falló (${r.status}). ${detalle.slice(0, 200)}`);
  }
  return r.json();
}

/* ═══════════════ Motor de reglas local ═══════════════
   Sin IA y sin red. Responde con los datos que ya están en pantalla. No
   entiende nada: reconoce palabras. Pero evita que Rachel se quede muda. */

const sinTildes = (s) =>
  s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

function responderLocal(texto, { agenda = [], carga = [], riesgo = [] } = {}) {
  const t = sinTildes(texto);
  const vacio = { acciones: [], alerta: false };

  if (!t || t === '__saludo__') {
    return { ...vacio, texto: 'Aquí estoy, Ethian. ¿Qué necesitas?' };
  }

  if (/\b(agenda|hoy|dia)\b/.test(t)) {
    if (!agenda.length) return { ...vacio, texto: 'Hoy no tienes nada agendado.' };
    const horas = (agenda.reduce((s, f) => s + (f.minutos ?? 0), 0) / 60).toFixed(1);
    const primero = agenda[0];
    const hora = new Date(primero.inicio).toLocaleTimeString('es-CO', {
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
    return {
      ...vacio,
      texto: `Hoy tienes ${agenda.length} bloques, ${horas} horas en total. `
           + `Lo primero es ${primero.titulo} a las ${hora}.`,
    };
  }

  if (/\b(carga|semana|semanal)\b/.test(t)) {
    if (!carga.length) return { ...vacio, texto: 'No tengo datos de carga todavía.' };
    const apretados = carga.filter((d) => d.sobrecargado);
    return {
      ...vacio,
      alerta: apretados.length > 0,
      texto: apretados.length
        ? `Tienes ${apretados.length} día${apretados.length > 1 ? 's' : ''} al límite esta semana.`
        : 'La semana está equilibrada.',
    };
  }

  if (/\b(riesgo|vence|deadline|entrega)\b/.test(t)) {
    const criticas = riesgo.filter((r) => r.imposible || r.vencida);
    if (!criticas.length) return { ...vacio, texto: 'Todo cabe en el tiempo disponible.' };
    return {
      ...vacio,
      alerta: true,
      texto: `Hay ${criticas.length} tarea${criticas.length > 1 ? 's' : ''} en riesgo. `
           + `La más apretada es ${criticas[0].titulo}.`,
    };
  }

  if (/\b(planifica|organiza|planear)\b/.test(t)) {
    return { ...vacio, texto: 'Para planificar necesito conexión con el servidor.' };
  }

  if (/\b(gracias|listo|vale)\b/.test(t)) {
    return { ...vacio, texto: 'Cuando quieras, Ethian.' };
  }

  if (/\b(hola|buenas|hey)\b/.test(t)) {
    return { ...vacio, texto: 'Hola, Ethian. ¿En qué te ayudo?' };
  }

  return {
    ...vacio,
    texto: 'Ahora mismo no tengo conexión con mi cerebro. '
         + 'Puedo contarte tu agenda, tu carga de la semana o tus tareas en riesgo.',
  };
}
