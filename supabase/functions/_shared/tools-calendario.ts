/**
 * Rachel · herramientas del calendario de Google
 *
 * Las que usa el agente de planeación para escribir en el Google Calendar de
 * Ethian y para leer lo que hay ahí. Reemplazan a las de la tabla `events`.
 *
 * Reglas que valen para todas:
 * - Lo que se escribe va al calendario principal, con la marca de Rachel y los
 *   avisos de Google (son los que suenan en su celular).
 * - Toda escritura correcta refresca el espejo ANTES de responder: «agrégame X»
 *   y «¿qué tengo el jueves?» no pueden contradecirse 15 minutos.
 * - Si Google falla, la respuesta es `{ ok: false, motivo }`. Nunca `ok: true`
 *   sin que Google lo haya confirmado.
 * - Nada aquí borra ni acorta series: eso pide confirmación con botones
 *   (ver las propuestas).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { Herramienta } from './gemini.ts';
import { crearEvento, ErrorGoogleAuth, leerEvento, modificarEvento } from './google.ts';
import {
  agruparSeries, construirCuerpoEvento, cuerpoDeCambios, mapearEvento, minutosEntre,
  notaDeFrescura, primeraFechaConDia, puedeModificar, textoPropuesta, validarEntrada,
  type CambiosEvento, type EntradaEvento, type EventoGoogle, type FilaOcurrencia,
} from './gcal.ts';
import {
  leerEstadoSync, refrescarSerie, type PayloadBorrar, type PayloadCerrar,
} from './gcal-service.ts';
import { leerAjustes } from './db.ts';
import { aInstante } from './planner.ts';
import { fechaLarga, hhmm } from './sanear.ts';
import { enviarMensaje } from './telegram.ts';

const CALENDARIO = 'primary';
const MAX_DIAS_LISTA = 60;
const MAX_CLASES = 20;
const DIA_MS = 86_400_000;

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** El motivo que el modelo le puede repetir a Ethian. */
function motivoDe(e: unknown): string {
  if (e instanceof ErrorGoogleAuth) {
    return 'Perdí el permiso de Google Calendar. Hay que volver a autorizarlo desde el PC.';
  }
  return (e as Error).message;
}

/**
 * El id real del calendario principal (su correo). El espejo guarda ese id,
 * no 'primary'; refrescar con 'primary' dejaría filas duplicadas hasta la
 * siguiente sincronización.
 */
function calendarioDe(ev: EventoGoogle & { organizer?: { email?: string } }): string {
  return ev.organizer?.email ?? CALENDARIO;
}

/**
 * Refresca el espejo sin poder tumbar la respuesta: lo escrito ya está en
 * Google, y si el refresco falla el cron lo arregla en 15 minutos. Decir
 * «no pude» de algo que sí quedó sería peor que una agenda un rato vieja.
 */
async function refrescar(sb: SupabaseClient, cal: string, id: string): Promise<void> {
  await refrescarSerie(sb, cal, id).catch((e) =>
    console.warn('[calendario] refresco del espejo:', (e as Error).message));
}

/**
 * Guarda la propuesta y manda por Telegram el mensaje con ✅ y ✖️. Nada se
 * toca en Google hasta que Ethian pulse ✅ (ver `aplicarPropuesta`).
 */
async function proponer(
  sb: SupabaseClient, accion: 'cerrar' | 'borrar', payload: PayloadCerrar | PayloadBorrar, texto: string,
): Promise<Record<string, unknown>> {
  const { telegram_chat_id } = await leerAjustes(sb);
  if (!telegram_chat_id) {
    return { ok: false, motivo: 'Telegram no está configurado: no tengo dónde pedir la confirmación.' };
  }
  const { data, error } = await sb.from('gcal_propuestas')
    .insert({ accion, payload }).select('id').single();
  if (error) return { ok: false, motivo: error.message };

  await enviarMensaje(telegram_chat_id, texto, [[
    { texto: accion === 'cerrar' ? '✅ Cerrar' : '✅ Borrar', dato: `gp:${data.id}` },
    { texto: '✖️ Cancelar', dato: `gx:${data.id}` },
  ]]);
  return {
    ok: true, propuesta_id: data.id, enviada: true,
    nota: 'Aún NO se ha hecho: espera a que Ethian pulse ✅ en el mensaje de Telegram.',
  };
}

/** Frase corta de lo creado, para que el modelo no tenga que inventarla. */
function resumir(e: EntradaEvento): string {
  const cuando = e.hora_inicio
    ? `${e.fecha} a las ${e.hora_inicio} (${e.duracion_min} min)`
    : `${e.fecha}, todo el día`;
  const repite = e.repetir && e.repetir !== 'no'
    ? `, ${e.repetir}${e.hasta ? ` hasta el ${e.hasta}` : ''}` : '';
  return `${e.titulo} · ${cuando}${repite}`;
}

/** Los mismos campos al crear y al modificar. */
const CAMPOS_EVENTO = {
  titulo: { type: 'string', description: 'Título, como lo diría Ethian.' },
  fecha: { type: 'string', description: 'Fecha local AAAA-MM-DD (la primera, si se repite).' },
  hora_inicio: {
    type: 'string',
    description: 'HH:MM en 24 horas. Omítela si es de todo el día (cumpleaños, pagos sin hora).',
  },
  duracion_min: { type: 'integer', description: 'Minutos. Por defecto 60 si tiene hora.' },
  avisos_min: {
    type: 'array', items: { type: 'integer' },
    description: 'Minutos antes para avisar, solo si Ethian pidió otros. 1440 = un día antes. ' +
      'Por defecto: 30 y 0 con hora; el día anterior a las 19:00 si es de todo el día.',
  },
  descripcion: { type: 'string', description: 'Notas opcionales.' },
};

export function crearHerramientasCalendario(sb: SupabaseClient, tz: string): Herramienta[] {
  return [
    {
      nombre: 'crear_evento_calendario',
      descripcion:
        'Agrega algo que OCURRE en una fecha al Google Calendar de Ethian: ' +
        'cumpleaños, citas, pagos, reuniones, recordatorios que se repiten. ' +
        'Google le avisa en el celular.',
      parametros: {
        type: 'object',
        properties: {
          ...CAMPOS_EVENTO,
          repetir: {
            type: 'string',
            enum: ['no', 'diaria', 'semanal', 'quincenal', 'mensual', 'anual'],
            description: "'anual' para cumpleaños; 'no' si pasa una sola vez.",
          },
          hasta: { type: 'string', description: 'Último día AAAA-MM-DD, si la repetición termina.' },
        },
        required: ['titulo', 'fecha'],
      },
      async ejecutar(a) {
        const v = validarEntrada(a);
        if (!v.ok) return { ok: false, motivo: v.motivo };
        try {
          const ev = await crearEvento(CALENDARIO, construirCuerpoEvento(v.entrada, tz));
          await refrescar(sb, calendarioDe(ev), ev.id);
          return { ok: true, event_id: ev.id, resumen: resumir(v.entrada) };
        } catch (e) {
          return { ok: false, motivo: motivoDe(e) };
        }
      },
    },

    {
      nombre: 'cargar_horario',
      descripcion:
        'Carga el horario de clases del semestre: una serie semanal por clase, ' +
        'desde el inicio hasta el fin del semestre.',
      parametros: {
        type: 'object',
        properties: {
          clases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                titulo: { type: 'string', description: 'Materia y salón, p. ej. «Redes - G206».' },
                dia_semana: { type: 'integer', description: '0 = domingo, 1 = lunes … 6 = sábado.' },
                hora_inicio: { type: 'string', description: 'HH:MM en 24 horas.' },
                hora_fin: { type: 'string', description: 'HH:MM en 24 horas.' },
              },
              required: ['titulo', 'dia_semana', 'hora_inicio', 'hora_fin'],
            },
          },
          desde: { type: 'string', description: 'Primer día del semestre, AAAA-MM-DD.' },
          hasta: { type: 'string', description: 'Último día del semestre, AAAA-MM-DD.' },
        },
        required: ['clases', 'desde', 'hasta'],
      },
      async ejecutar(a) {
        const clases = Array.isArray(a.clases) ? a.clases.slice(0, MAX_CLASES) : [];
        if (!clases.length) return { ok: false, motivo: 'No llegó ninguna clase.' };

        const creadas: string[] = [];
        const fallidas: { titulo: string; motivo: string }[] = [];
        const paraRefrescar: { cal: string; id: string }[] = [];

        for (const c of clases as Record<string, unknown>[]) {
          const titulo = String(c.titulo ?? '').trim() || '(sin título)';
          const dia = Number(c.dia_semana);
          const duracion = minutosEntre(String(c.hora_inicio ?? ''), String(c.hora_fin ?? ''));
          if (!Number.isInteger(dia) || dia < 0 || dia > 6 || !duracion) {
            fallidas.push({ titulo, motivo: 'día u horas inválidos' });
            continue;
          }
          const desde = String(a.desde ?? '');
          const v = validarEntrada({
            titulo,
            fecha: /^\d{4}-\d{2}-\d{2}$/.test(desde) ? primeraFechaConDia(desde, dia) : desde,
            hora_inicio: c.hora_inicio,
            duracion_min: duracion,
            repetir: 'semanal',
            hasta: a.hasta,
          });
          if (!v.ok) {
            fallidas.push({ titulo, motivo: v.motivo });
            continue;
          }
          try {
            const ev = await crearEvento(CALENDARIO, construirCuerpoEvento(v.entrada, tz));
            creadas.push(`${titulo} (${DIAS[dia]} ${v.entrada.hora_inicio})`);
            paraRefrescar.push({ cal: calendarioDe(ev), id: ev.id });
          } catch (e) {
            // Sin permiso, las demás fallarían igual: se para aquí.
            if (e instanceof ErrorGoogleAuth) return { ok: false, motivo: motivoDe(e), creadas };
            fallidas.push({ titulo, motivo: motivoDe(e) });
          }
        }

        // Lo creado ya está en Google: si el refresco falla, lo arregla el cron.
        for (const r of paraRefrescar) await refrescar(sb, r.cal, r.id);

        return { ok: creadas.length > 0, creadas, fallidas };
      },
    },

    {
      nombre: 'listar_calendario',
      descripcion:
        'Lo que hay en su Google Calendar entre dos fechas (máximo 60 días): ' +
        'clases, citas, cumpleaños, todo. Trae el event_id para modificar.',
      parametros: {
        type: 'object',
        properties: {
          desde: { type: 'string', description: 'Primer día, AAAA-MM-DD.' },
          hasta: { type: 'string', description: 'Último día (incluido), AAAA-MM-DD.' },
        },
        required: ['desde', 'hasta'],
      },
      async ejecutar(a) {
        const fecha = /^\d{4}-\d{2}-\d{2}$/;
        if (!fecha.test(String(a.desde)) || !fecha.test(String(a.hasta))) {
          return { ok: false, motivo: 'Las fechas van como AAAA-MM-DD.' };
        }
        const desde = aInstante(String(a.desde), 0, tz);
        const hasta = Math.min(aInstante(String(a.hasta), 0, tz) + DIA_MS, desde + MAX_DIAS_LISTA * DIA_MS);
        if (hasta <= desde) return { ok: false, motivo: 'hasta va después de desde.' };

        const [{ data, error }, sync] = await Promise.all([
          sb.from('gcal_ocurrencias')
            .select('event_id, serie_id, titulo, inicio, fin, todo_el_dia, ocupa, creado_por_rachel')
            .gte('inicio', new Date(desde).toISOString())
            .lt('inicio', new Date(hasta).toISOString())
            .order('inicio')
            .limit(200),
          leerEstadoSync(sb),
        ]);
        if (error) throw new Error(error.message);
        const nota = notaDeFrescura(sync.ultima_sync_ok, new Date(), tz);

        return {
          zona: tz,
          ...(nota ? { nota_calendario: nota } : {}),
          eventos: (data ?? []).map((f: Record<string, any>) => ({
            event_id: f.event_id,
            titulo: f.titulo,
            dia: fechaLarga(f.inicio, tz),
            desde: f.todo_el_dia ? 'todo el día' : hhmm(f.inicio, tz),
            hasta: f.todo_el_dia ? 'todo el día' : hhmm(f.fin, tz),
            se_repite: Boolean(f.serie_id),
            ocupa_tiempo: f.ocupa,
            creado_por_rachel: f.creado_por_rachel,
          })),
        };
      },
    },

    {
      nombre: 'modificar_evento_calendario',
      descripcion:
        'Cambia un evento de su Google Calendar: título, fecha, hora, duración, ' +
        'avisos o notas. Con serie=true cambia todas las repeticiones. No acorta ' +
        'ni borra series.',
      parametros: {
        type: 'object',
        properties: {
          event_id: { type: 'string', description: 'El event_id que dio listar_calendario.' },
          serie: { type: 'boolean', description: 'true = toda la serie; false = solo esta vez.' },
          cambios: {
            type: 'object',
            properties: CAMPOS_EVENTO,
            description: 'Solo los campos que cambian.',
          },
          nombrado_explicitamente: {
            type: 'boolean',
            description: 'true SOLO si Ethian nombró este evento en su frase ' +
              '(«mueve mi clase de Redes»). Nunca lo deduzcas.',
          },
        },
        required: ['event_id', 'cambios'],
      },
      async ejecutar(a) {
        const { data: fila } = await sb.from('gcal_ocurrencias')
          .select('calendar_id, event_id, serie_id')
          .eq('event_id', String(a.event_id ?? ''))
          .maybeSingle();
        if (!fila) return { ok: false, motivo: 'no_encontrado' };

        const objetivo = a.serie === true && fila.serie_id ? fila.serie_id : fila.event_id;
        try {
          // Se lee de Google, no del espejo: la base de los cambios tiene que
          // ser el evento tal como está ahora, y para una serie, su primera
          // ocurrencia (no la de esta semana, o se borraría el historial).
          const ev = await leerEvento(fila.calendar_id, objetivo);
          const actual = mapearEvento(ev, fila.calendar_id, tz) as FilaOcurrencia | null;
          if (!actual) return { ok: false, motivo: 'no_encontrado' };

          if (!puedeModificar(actual.creado_por_rachel, a.nombrado_explicitamente === true)) {
            return { ok: false, motivo: 'no_creado_por_rachel' };
          }

          const patch = cuerpoDeCambios(actual, (a.cambios ?? {}) as CambiosEvento, tz);
          if (!Object.keys(patch).length) return { ok: false, motivo: 'No llegó ningún cambio.' };

          await modificarEvento(fila.calendar_id, objetivo, patch);
          await refrescar(sb, fila.calendar_id, objetivo);
          return { ok: true };
        } catch (e) {
          return { ok: false, motivo: motivoDe(e) };
        }
      },
    },

    {
      nombre: 'series_activas',
      descripcion:
        'Las series que siguen repitiéndose y ocupan tiempo (clases, turnos), ' +
        'una por serie. Úsala para limpiar el semestre: muéstraselas y pregunta ' +
        'cuáles terminaron y cuándo fue la última vez.',
      parametros: { type: 'object', properties: {} },
      async ejecutar() {
        const { data, error } = await sb.from('gcal_ocurrencias')
          .select('calendar_id, event_id, serie_id, titulo, descripcion, inicio, fin, todo_el_dia, ocupa, creado_por_rachel')
          .not('serie_id', 'is', null)
          .gt('inicio', new Date().toISOString());
        if (error) throw new Error(error.message);
        return {
          series: agruparSeries((data ?? []) as FilaOcurrencia[], new Date(), tz).map((s) => ({
            serie_id: s.serie_id,
            titulo: s.titulo,
            dia: DIAS[s.dia_semana],
            hora: s.hora,
            proxima: fechaLarga(s.proxima, tz),
            creado_por_rachel: s.creado_por_rachel,
          })),
        };
      },
    },

    {
      nombre: 'proponer_cerrar_series',
      descripcion:
        'Propone que unas series dejen de repetirse después de un día (p. ej. ' +
        'las clases del semestre que terminó). No borra lo que ya pasó. Le ' +
        'manda a Ethian un mensaje con botones; NADA cambia hasta que pulse ✅.',
      parametros: {
        type: 'object',
        properties: {
          serie_ids: { type: 'array', items: { type: 'string' }, description: 'De series_activas.' },
          ultimo_dia: { type: 'string', description: 'Último día que ocurren, AAAA-MM-DD (incluido).' },
        },
        required: ['serie_ids', 'ultimo_dia'],
      },
      async ejecutar(a) {
        const ultimo = String(a.ultimo_dia ?? '');
        if (!validarEntrada({ titulo: 'x', fecha: ultimo }).ok) {
          return { ok: false, motivo: 'ultimo_dia va como AAAA-MM-DD.' };
        }
        const ids = Array.isArray(a.serie_ids) ? [...new Set(a.serie_ids.map(String))] : [];
        if (!ids.length) return { ok: false, motivo: 'No llegó ninguna serie.' };

        const { data, error } = await sb.from('gcal_ocurrencias')
          .select('serie_id, calendar_id, titulo')
          .in('serie_id', ids);
        if (error) throw new Error(error.message);
        const porSerie = new Map<string, { serie_id: string; calendar_id: string; titulo: string }>();
        for (const f of data ?? []) porSerie.set(f.serie_id, f);
        const series = ids.map((id) => porSerie.get(id)).filter((s) => s !== undefined);
        const desconocidas = ids.filter((id) => !porSerie.has(id));
        if (!series.length) return { ok: false, motivo: 'no_encontrado', desconocidas };

        const r = await proponer(sb, 'cerrar', { ultimo_dia: ultimo, series },
          textoPropuesta('cerrar', series.map((s) => s.titulo), ultimo));
        return desconocidas.length ? { ...r, desconocidas } : r;
      },
    },

    {
      nombre: 'proponer_borrar_evento',
      descripcion:
        'Propone borrar un evento de su Google Calendar (una vez, o toda la ' +
        'serie con serie=true). Le manda un mensaje con botones; NADA se borra ' +
        'hasta que pulse ✅. Para que una serie solo deje de repetirse, usa ' +
        'proponer_cerrar_series: conserva lo que ya pasó.',
      parametros: {
        type: 'object',
        properties: {
          event_id: { type: 'string', description: 'El event_id que dio listar_calendario.' },
          serie: { type: 'boolean', description: 'true = borrar toda la serie.' },
          nombrado_explicitamente: {
            type: 'boolean',
            description: 'true SOLO si Ethian nombró este evento en su frase. Nunca lo deduzcas.',
          },
        },
        required: ['event_id'],
      },
      async ejecutar(a) {
        const { data: fila } = await sb.from('gcal_ocurrencias')
          .select('calendar_id, event_id, serie_id, titulo, inicio, creado_por_rachel')
          .eq('event_id', String(a.event_id ?? ''))
          .maybeSingle();
        if (!fila) return { ok: false, motivo: 'no_encontrado' };
        if (!puedeModificar(fila.creado_por_rachel, a.nombrado_explicitamente === true)) {
          return { ok: false, motivo: 'no_creado_por_rachel' };
        }

        // Una sola ocurrencia lleva su fecha en el mensaje: «Gimnasio» a secas
        // no dice cuál de todas se va a borrar.
        const serie = a.serie === true && Boolean(fila.serie_id);
        const payload: PayloadBorrar = {
          calendar_id: fila.calendar_id,
          event_id: serie ? fila.serie_id : fila.event_id,
          titulo: serie ? fila.titulo : `${fila.titulo} (${fechaLarga(fila.inicio, tz)})`,
          serie,
        };
        return await proponer(sb, 'borrar', payload, textoPropuesta('borrar', [payload.titulo], null, serie));
      },
    },
  ];
}
