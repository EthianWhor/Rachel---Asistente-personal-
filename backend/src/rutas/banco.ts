/**
 * Rachel · webhook de notificaciones bancarias
 *
 * La ingesta sin fricción: el celular ve una notificación del banco, la reenvía
 * aquí, y el gasto queda registrado sin que Ethian toque nada. En Android lo
 * dispara MacroDroid con un trigger de notificación y una acción HTTP.
 *
 * Vive en el backend local y no en una Edge Function a propósito: el taller
 * pide que la automatización del móvil llegue al servidor propio por la IP
 * privada de Tailscale, sin puertos abiertos ni túneles públicos.
 *
 * CUATRO REGLAS QUE NO SE NEGOCIAN
 *
 * 1. El secreto se valida antes de mirar el cuerpo. Es lo único que separa
 *    esto de que cualquiera en la red pueda inventarle gastos.
 * 2. Se responde 200 enseguida y se procesa después. MacroDroid reintenta
 *    cuando algo falla, y cada reintento sería otra fila — la misma lección
 *    que ya está escrita en la cabecera de telegram-webhook.
 * 3. La notificación se guarda ANTES de llamar a Gemini. Si la extracción
 *    falla —formato nuevo del banco, cuota agotada, un 503— el texto crudo
 *    queda y el gasto se puede recuperar. Sin eso, un fallo de extracción es
 *    dinero que desaparece sin dejar rastro, que es el peor modo de fallo
 *    posible para algo automático: nadie se entera.
 * 4. La huella decide si ya estaba. No el texto, ni la hora de llegada.
 */

import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';

import { admin, leerAjustes, leerCategorias } from '../../../supabase/functions/_shared/db.ts';
import { extraerMovimientoBancario } from '../../../supabase/functions/_shared/extraccion.ts';
import { huellaDe } from '../../../supabase/functions/_shared/tools-finanzas.ts';

/** Por debajo de esto la fila entra como 'por_revisar' y no cuenta al saldo. */
const CONFIANZA_MINIMA = 0.8;

/** Una notificación de banco no ocupa más. El tope evita que alguien llene la RAM. */
const MAX_TEXTO = 4_000;

/**
 * Comparación en tiempo constante. Con un `===` normal, el tiempo que tarda en
 * fallar delata cuántos caracteres del secreto van bien, y eso se puede usar
 * para adivinarlo carácter a carácter.
 */
function secretoValido(recibido: unknown): boolean {
  const esperado = process.env.RACHEL_WEBHOOK_SECRETO ?? '';
  if (!esperado || typeof recibido !== 'string') return false;

  const a = Buffer.from(recibido);
  const b = Buffer.from(esperado);
  // timingSafeEqual exige longitudes iguales; comparar la longitud aparte no
  // filtra nada útil, porque la longitud del secreto no es lo secreto.
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function webhookBanco(req: Request, res: Response) {
  if (!secretoValido(req.header('x-rachel-secreto'))) {
    res.status(401).json({ error: 'Secreto inválido.' });
    return;
  }

  const texto = String(req.body?.texto ?? '').trim().slice(0, MAX_TEXTO);
  const app = req.body?.app ? String(req.body.app).slice(0, 120) : null;

  if (!texto) {
    res.status(400).json({ error: 'Falta `texto`.' });
    return;
  }

  // Regla 2: se contesta ya. Lo que venga después no puede cambiar la
  // respuesta, y por eso tampoco puede provocar un reintento.
  res.json({ ok: true, recibido: true });

  procesar(texto, app).catch((e) => {
    console.error('[webhook-banco] fallo al procesar:', (e as Error).message);
  });
}

async function procesar(texto: string, app: string | null) {
  const sb = admin();

  // Regla 3: primero se guarda el crudo, pase lo que pase después.
  const { data: notificacion, error: errorNotif } = await sb
    .from('bank_notifications')
    .insert({ texto, app })
    .select('id')
    .single();

  if (errorNotif) throw new Error(`No pude guardar la notificación: ${errorNotif.message}`);

  const marcar = (parche: Record<string, unknown>) =>
    sb.from('bank_notifications').update(parche).eq('id', notificacion.id);

  try {
    const [ajustes, categorias] = await Promise.all([leerAjustes(sb), leerCategorias(sb)]);
    const leido = await extraerMovimientoBancario({ texto, categorias, app });

    if (!leido.reconocido) {
      // No es un fallo: muchas notificaciones son avisos de saldo, promociones
      // o códigos. Se marca procesada para no reintentarla eternamente, y se
      // anota qué era por si hay que revisar el criterio.
      await marcar({
        procesada: true,
        error: `No era un movimiento: ${leido.que_es ?? 'no reconocido'}`,
      });
      console.log(`[webhook-banco] descartada: ${leido.que_es ?? 'sin movimiento'}`);
      return;
    }

    const tz = ajustes.timezone;
    let registradas = 0;
    let primerId: string | null = null;

    for (const m of leido.movimientos) {
      const ocurrio_en = m.fecha
        ? new Date(`${m.fecha}T12:00:00Z`).toISOString()
        : new Date().toISOString();

      const categoriaId = m.categoria
        ? (await sb.from('categories').select('id').eq('nombre', m.categoria).maybeSingle()).data?.id
        : null;

      const fila = {
        tipo: 'gasto',
        monto: m.total,
        moneda: m.moneda,
        comercio: m.comercio,
        ocurrio_en,
        medio: m.medio,
        category_id: categoriaId ?? null,
        origen: 'notificacion',
        confianza: m.confianza,
        estado: m.confianza >= CONFIANZA_MINIMA ? 'confirmada' : 'por_revisar',
        crudo: { texto, app, leido: m },
        huella: huellaDe(
          { monto: m.total, comercio: m.comercio, ocurrio_en, medio: m.medio },
          tz,
        ),
      };

      const { data, error } = await sb
        .from('transactions').insert(fila).select('id').single();

      if (error) {
        // Regla 4: el 23505 es el índice único haciendo su trabajo. No es un
        // fallo, es la segunda vez que llega la misma notificación.
        if (error.code === '23505') {
          console.log(`[webhook-banco] duplicado ignorado: ${fila.huella}`);
          continue;
        }
        throw new Error(error.message);
      }

      registradas += 1;
      primerId ??= data.id;
      console.log(
        `[webhook-banco] ${fila.estado}: ${m.total} ${m.moneda}` +
        `${m.comercio ? ` en ${m.comercio}` : ''} (confianza ${m.confianza})`,
      );
    }

    await marcar({
      procesada: true,
      transaction_id: primerId,
      error: registradas ? null : 'Todos los movimientos ya estaban registrados',
    });
  } catch (e) {
    // El texto crudo sigue en la tabla: esto se puede reprocesar a mano.
    await marcar({ error: (e as Error).message.slice(0, 500) });
    throw e;
  }
}
