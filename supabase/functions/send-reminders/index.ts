/**
 * Rachel · envío de recordatorios
 *
 * La invoca pg_cron cada 15 minutos (ver 0003_cron.sql). Hace dos cosas:
 *
 *   1. Vacía la cola: manda los `reminders` pendientes que ya vencieron.
 *   2. Manda el resumen diario a la hora que Ethian configuró, una vez al día.
 *
 * Es idempotente por diseño: solo envía lo que está en estado 'pendiente' y lo
 * marca antes de darlo por bueno. Si el cron se dispara dos veces o pg_net
 * reintenta, no llegan mensajes duplicados.
 */

import { admin, json, leerAjustes } from '../_shared/db.ts';
import { leerEstadoSync, leerProximasFechas } from '../_shared/gcal-service.ts';
import { lineasProximas, notaDeFrescura } from '../_shared/gcal.ts';
import { enviarMensaje, escapar } from '../_shared/telegram.ts';

const LOTE = 25;   // tope por ejecución; lo que sobre va en la siguiente

Deno.serve(async () => {
  try {
    const sb = admin();
    const ajustes = await leerAjustes(sb);
    const chatId = ajustes.telegram_chat_id;

    if (!chatId) {
      return json({
        omitido: 'Sin telegram_chat_id. Escríbele /start al bot.',
      });
    }

    const resumen = await quizaResumenDiario(sb, ajustes, chatId);
    const enviados = await vaciarCola(sb, chatId);

    // Los avisos de cumpleaños, citas y pagos ya no se encolan aquí: viven en
    // Google Calendar y es Google quien los manda al celular.
    return json({ enviados, resumen_diario: resumen });
  } catch (e) {
    const err = e as Error;
    console.error('[send-reminders]', err);
    return json({ error: err.message }, 500);
  }
});

/* ═══════════════ Cola de recordatorios ═══════════════ */

async function vaciarCola(sb: ReturnType<typeof admin>, chatId: number) {
  const { data: pendientes, error } = await sb
    .from('reminders')
    .select('id, task_id, tipo, mensaje, intentos')
    .eq('estado', 'pendiente')
    .lte('enviar_en', new Date().toISOString())
    .order('enviar_en')
    .limit(LOTE);

  if (error) throw new Error(error.message);
  if (!pendientes?.length) return 0;

  let contador = 0;

  for (const r of pendientes) {
    try {
      await enviarMensaje(chatId, r.mensaje, botonesPara(r));
      await sb.from('reminders')
        .update({ estado: 'enviado', enviado_en: new Date().toISOString() })
        .eq('id', r.id);
      contador++;
    } catch (e) {
      const intentos = (r.intentos ?? 0) + 1;
      await sb.from('reminders').update({
        // Tres oportunidades; después se deja de intentar y queda registrado.
        estado: intentos >= 3 ? 'fallido' : 'pendiente',
        intentos,
        error: (e as Error).message.slice(0, 500),
      }).eq('id', r.id);
      console.warn(`[reminder ${r.id}]`, (e as Error).message);
    }
  }

  return contador;
}

function botonesPara(r: { id: string; task_id: string | null; tipo: string }) {
  if (!r.task_id) return undefined;

  if (r.tipo === 'bloque') {
    return [[
      { texto: '✅ Hecho', dato: `hecho:${r.task_id}` },
      { texto: '⏰ +1h', dato: `mas:${r.id}` },
      { texto: '⏭ Mañana', dato: `man:${r.id}` },
    ]];
  }
  return [[{ texto: '✅ Hecho', dato: `hecho:${r.task_id}` }]];
}

/* ═══════════════ Resumen diario ═══════════════ */

/** Fecha y minuto del día en la zona de Ethian. */
function ahoraLocal(tz: string) {
  const ahora = new Date();
  const fecha = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(ahora);
  const hora = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(ahora);
  const [h, m] = hora.split(':').map(Number);
  return { fecha, minutos: h * 60 + m };
}

async function quizaResumenDiario(
  sb: ReturnType<typeof admin>,
  ajustes: Awaited<ReturnType<typeof leerAjustes>>,
  chatId: number,
): Promise<boolean> {
  const { fecha, minutos } = ahoraLocal(ajustes.timezone);
  const [hr, mr] = ajustes.hora_resumen_diario.split(':').map(Number);
  const objetivo = hr * 60 + mr;

  // Todavía no es la hora. La ventana de 2 h evita mandarlo a medianoche si
  // el cron estuvo caído toda la mañana.
  if (minutos < objetivo || minutos > objetivo + 120) return false;

  const { data: ultimo } = await sb
    .from('reminders')
    .select('enviar_en')
    .eq('tipo', 'resumen_diario')
    .order('enviar_en', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (ultimo) {
    const fechaUltimo = new Intl.DateTimeFormat('en-CA', {
      timeZone: ajustes.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(ultimo.enviar_en));
    if (fechaUltimo === fecha) return false;   // ya salió hoy
  }

  const texto = await redactarResumen(sb, ajustes.nombre, ajustes.timezone);

  // Se registra ANTES de enviar: si el envío falla, mejor perder un resumen
  // que mandarlo en bucle cada 15 minutos.
  await sb.from('reminders').insert({
    tipo: 'resumen_diario',
    enviar_en: new Date().toISOString(),
    mensaje: texto,
    estado: 'enviado',
    enviado_en: new Date().toISOString(),
  });

  await enviarMensaje(chatId, texto);
  return true;
}

async function redactarResumen(
  sb: ReturnType<typeof admin>,
  nombre: string,
  tz: string,
) {
  const [agenda, carga, riesgo, proximas, sync] = await Promise.all([
    sb.from('v_agenda_hoy').select('titulo, contexto, inicio, minutos, origen').order('inicio'),
    sb.from('v_carga_semanal').select('dia, horas_comprometidas, sobrecargado').order('dia'),
    sb.from('v_tareas_en_riesgo').select('titulo, imposible, vencida').order('holgura_min'),
    // Si falla, el resumen sale igual sin esa sección: es un extra, no el núcleo.
    leerProximasFechas(sb, tz).catch(() => []),
    leerEstadoSync(sb),
  ]);

  const hoy = agenda.data ?? [];
  const lineas: string[] = [`☀️ Buenos días, ${nombre}.`, ''];

  // Primero: si el calendario no se ha podido leer, todo lo de abajo puede
  // estar viejo y Ethian tiene que saberlo antes de fiarse.
  const nota = notaDeFrescura(sync.ultima_sync_ok, new Date(), tz);
  if (nota) lineas.push(escapar(nota), '');

  // El aviso "del mismo día" de una fecha especial ES este resumen: sale a la
  // misma hora, así que encolar un segundo mensaje sería mandarlo dos veces.
  // Solo van arriba los de TODO EL DÍA; los que tienen hora ya salen abajo, en
  // su sitio, y aquí aparecerían a las 00:00 pareciendo ruido justo el día que
  // más importan.
  const fechas = hoy.filter((e) => e.origen === 'evento' && !e.minutos);
  if (fechas.length) {
    for (const f of fechas) lineas.push(`📅 <b>Hoy:</b> ${escapar(f.titulo)}`);
    lineas.push('');
  }

  if (!hoy.length) {
    lineas.push('Hoy no tienes nada agendado.');
  } else {
    const total = hoy.reduce((s, e) => s + (e.minutos ?? 0), 0);
    lineas.push(`<b>Hoy</b> · ${hoy.length} bloques, ${(total / 60).toFixed(1)} h`);
    for (const e of hoy.slice(0, 8)) {
      // La vista devuelve UTC; hay que mostrarlo en la zona de Ethian.
      const h = new Date(e.inicio).toLocaleTimeString('es-CO', {
        hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz,
      });
      const icono = e.origen === 'fijo' ? '📌' : e.origen === 'evento' ? '📅' : '▸';
      lineas.push(`  ${icono} ${e.minutos ? h : 'todo el día'} ${escapar(e.titulo)}`);
    }
  }

  if (proximas.length) {
    lineas.push('', `📆 <b>Próximos días</b>`, ...lineasProximas(proximas, tz));
  }

  const criticas = (riesgo.data ?? []).filter((r) => r.imposible || r.vencida);
  if (criticas.length) {
    lineas.push('', `⚠️ <b>En riesgo</b>`);
    for (const r of criticas.slice(0, 3)) {
      lineas.push(`  · ${escapar(r.titulo)}${r.vencida ? ' (vencida)' : ''}`);
    }
  }

  const apretados = (carga.data ?? []).filter((d) => d.sobrecargado);
  if (apretados.length) {
    lineas.push('', `🔴 ${apretados.length} día(s) de esta semana por encima de tu tope.`);
  }

  return lineas.join('\n');
}
