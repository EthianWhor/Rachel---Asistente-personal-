# Diseño · Rachel ↔ Google Calendar

Fecha: 2026-12-01 · Estado: **borrador para aprobación**

---

## 1 · Intención

Google Calendar es el centro de avisos de Ethian: sus clases están ahí con dos
notificaciones de Google (30 minutos antes y al empezar), y así se entera de lo
que viene. Eso funciona y no se toca.

Lo que se quiere es que Rachel **trabaje sobre ese calendario**:

1. **Escribir** en él hablándole por Telegram: «agrégame un recordatorio
   mensual / quincenal / semanal para tal cosa», «agrégame el cumpleaños de
   Juan el 14 de marzo», «este semestre tengo Redes los lunes de 9 a 11». Cada
   cosa que crea queda **con sus notificaciones de Google ya puestas**, como las
   que Ethian configura a mano hoy.
2. **Leer** lo que Ethian agrega directamente desde el celular y **tenerlo en
   cuenta**: al planificar, al responder «¿me alcanza el tiempo?» y en el
   resumen de la mañana.
3. **Limpiar el semestre pasado**: cortar las clases repetidas que ya no
   aplican.
4. Ser la base para el siguiente paso: **cargar el horario nuevo desde una foto**.

## 2 · Objetivos, no-objetivos y anti-objetivos

**Objetivos**
- Google Calendar es la fuente de verdad de todo lo que tiene fecha y hora
  (clases, turnos, citas, cumpleaños, recordatorios recurrentes).
- Rachel crea, modifica y corta eventos en Google con las notificaciones
  propias de Ethian.
- Todo lo que hay en Google (lo puso Rachel o lo puso Ethian) cuenta como
  tiempo ocupado para el planificador y aparece en la agenda y en el resumen.
- Sigue costando 0 pesos.

**No-objetivos (por ahora)**
- Cargar el horario desde una foto: es el paso siguiente, construido sobre la
  herramienta de horario de este diseño.
- Escribir en Google los bloques de estudio que coloca el planificador: siguen
  en Rachel con su aviso de Telegram de siempre.
- Varios usuarios, WhatsApp, invitar a otras personas a los eventos.

**Anti-objetivos** (aunque funcione, sería un fracaso si…)
- …a Ethian le llega **el mismo aviso dos veces** (Google y Telegram).
- …Rachel **borra historial**: las clases pasadas deben seguir viéndose en el
  calendario en sus fechas.
- …Rachel **cambia o borra algo que Ethian puso a mano** sin que él lo pida y lo
  confirme.
- …los eventos que crea Rachel quedan **sin las notificaciones** que Ethian
  espera.

## 3 · Restricciones

- Todo corre en Supabase (Edge Functions + pg_cron). No hay servidor propio.
- Capas gratuitas: Google Calendar API (sin costo), Supabase gratis
  (500 K invocaciones/mes), Gemini gratis.
- **Las notificaciones de un evento en Google son de quien lo crea.** Por eso
  Rachel tiene que actuar **con la cuenta de Google de Ethian** (OAuth), no con
  una cuenta de servicio con la que se comparte el calendario. *A verificar en
  el paso 0.*
- Con OAuth en una app de Google en modo «prueba», el permiso caduca cada 7
  días. La app se publica en modo **«producción» sin verificar** (válido para
  uso personal; aparece una advertencia de «app no verificada» la primera vez).
  *A verificar en el paso 0.*
- Zona horaria `America/Bogota` (ya está en `settings.timezone`).

## 4 · Enfoques considerados

| | Enfoque | Qué cambia | Contra |
|---|---|---|---|
| A | Google como única fuente, **consultado en vivo** en cada pregunta | Rachel deja de guardar horario y fechas | Hay que reescribir el planificador y las vistas SQL para que trabajen con datos traídos en cada consulta; cada respuesta es más lenta |
| **B** | **Google manda; Rachel guarda una copia que refresca cada ~15 min** | Una tabla espejo reemplaza a `fixed_blocks` y `events` como entrada de las vistas y del planificador | Lo que se agrega desde el celular puede tardar hasta 15 min en llegar; el código de sincronización es más trabajoso |
| C | Sincronización de ida y vuelta entre las tablas de Rachel y Google | Se mantienen las dos copias editables | Conflictos y duplicados: justo el anti-objetivo |

**Elegido: B** (lo eligió Ethian). Conserva lo que ya funciona (planificador
determinista, vistas, resumen) y respeta que Google sea donde viven sus avisos.

## 5 · Diseño

### 5.1 Autorización (una sola vez)

- Proyecto en Google Cloud con la Calendar API activada y un cliente OAuth.
  Permisos: leer y escribir eventos (`calendar.events`) y listar calendarios
  (`calendar.calendarlist.readonly`).
- Un script local de un solo uso (`scripts/google-autorizar.ts`, Node) abre el
  navegador, Ethian acepta, y el script imprime el *refresh token*.
- Se guardan como secretos de Supabase: `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`. Nunca en el repo.
- `_shared/google.ts` cambia el refresh token por un access token cuando lo
  necesita y lo usa en las llamadas.

### 5.2 La copia (espejo)

Tabla nueva `gcal_ocurrencias`: **una fila por ocurrencia** ya expandida (una
clase semanal da una fila por semana dentro de la ventana).

| Columna | Qué guarda |
|---|---|
| `calendar_id`, `event_id` | de dónde viene en Google (`event_id` es el de la ocurrencia) |
| `serie_id` | el `recurringEventId` si es parte de una serie |
| `titulo`, `descripcion` | |
| `inicio`, `fin` | `timestamptz`; para los de todo el día, medianoche local |
| `todo_el_dia` | bool |
| `ocupa` | false si en Google está marcado como «disponible» o es de todo el día |
| `creado_por_rachel` | se reconoce por una propiedad privada que Rachel pone al crear |
| `actualizado` | |

Tabla `gcal_calendarios`: qué calendarios se leen, cuál es el de escritura y
cuándo fue la última sincronización correcta.

**Ventana:** desde hace 1 día hasta dentro de 60 días.

**Refresco:** una Edge Function nueva, `gcal-sync`, llamada por pg_cron cada
15 minutos. En cada pasada:
1. Lista los calendarios visibles.
2. Por cada uno, pide los eventos de la ventana ya expandidos.
3. Reemplaza el contenido de la ventana en una sola transacción.

Es una relectura completa de la ventana, no incremental. Para un calendario
personal son pocos cientos de filas, gasta unas 3 000 invocaciones al mes y
evita la complejidad de los tokens de sincronización con eventos repetidos
infinitos.

**Después de cada escritura**, Rachel refresca de inmediato esa serie en la
copia, para que «agrégame X» y «¿qué tengo el jueves?» sean coherentes sin
esperar 15 minutos.

### 5.3 Qué lee de la copia

- `v_agenda_horizonte`: las ramas de `fixed_blocks` y `events` se reemplazan
  por una rama `origen = 'google'` desde `gcal_ocurrencias`. La rama de bloques
  de estudio (`scheduled_blocks`) no cambia.
- `v_carga_semanal`: las horas de ocurrencias con `ocupa = true` van a
  `horas_fijas`, igual que hoy las clases y las citas.
- `v_tareas_en_riesgo`: cuenta también el tiempo ocupado en Google. Hoy ignora
  los eventos: es una brecha que se cierra.
- Planificador: `leerBloquesFijos()` y `leerEventosOcupados()` se reemplazan
  por una sola lectura de ocurrencias ocupadas, entregadas como `Ocupado` con
  `cuenta_en_tope: false`, igual que hoy las citas.
- `fixed_blocks` y `events` **no se borran**: dejan de usarse. Sus filas del
  semestre del taller quedan como historia.

### 5.4 Qué escribe (herramientas del agente de planeación)

Reemplazan a `crear_evento`, `actualizar_evento` y `borrar_evento`.
`mostrar_horario`, `consultar_agenda` y `consultar_carga` siguen igual, porque
leen de las vistas.

| Herramienta | Qué hace |
|---|---|
| `crear_evento_calendario` | Título, fecha, hora y duración (o todo el día), repetición (`no`, `diaria`, `semanal`, `quincenal`, `mensual`, `anual`, con fecha de fin opcional) y notificaciones. Construye la regla de repetición (RRULE). |
| `cargar_horario` | Varias clases semanales de una vez, con día, hora, materia y fechas de inicio y fin del semestre. Es lo que usará después la foto. |
| `listar_calendario` | Lo que hay en un rango (lee la copia). |
| `modificar_evento_calendario` | Cambia un evento o una serie. Solo los creados por Rachel, salvo que Ethian nombre el evento explícitamente. |
| `cerrar_series` | Para limpiar el semestre: propone las series repetidas que coinciden (por ejemplo, las clases semanales con ocurrencias en el semestre pasado) y, **tras confirmación con botones en Telegram**, les pone fecha de fin. Nunca borra. |

**Notificaciones por defecto** (Ethian puede pedir otras en la frase):
- Con hora: 30 minutos antes y al empezar (0 min), como sus clases de hoy.
- Todo el día (cumpleaños, pagos): el día anterior a las 7 p. m. *(decisión
  mía: Google no permite avisos de todo el día después de la medianoche del
  propio día)*.

**Borrar** algo que Ethian puso a mano, o cualquier serie, siempre pide
confirmación con botones. Borrar un evento suelto que creó Rachel también la
pide.

### 5.5 Avisos: quién notifica qué

| Qué | Quién avisa |
|---|---|
| Todo lo que está en Google (clases, citas, cumpleaños, recordatorios) | **Google**, con las notificaciones del evento |
| Resumen de la mañana | Telegram: la agenda de hoy (incluye Google) + fechas de los próximos 7 días |
| Bloques de estudio y entregas de tareas | Telegram, como hoy |

Los avisos de Telegram de `events` (`evento_7d`, `evento_1d`, `evento_30min`)
se apagan: como esa tabla deja de usarse, no se generan nuevos.

### 5.6 Cuando algo falla

- Si Google rechaza el token (revocado o caducado): `gcal-sync` lo marca en
  `gcal_calendarios`, avisa **una vez** por Telegram con el paso para
  reautorizar, y la copia se conserva tal cual.
- Si la última sincronización correcta tiene más de 1 hora, el resumen y las
  respuestas de agenda llevan una nota: «tu calendario no se ha actualizado
  desde las …».
- Si falla una escritura, Rachel dice que no se guardó. Nunca da por hecho lo
  que Google no confirmó.

## 6 · Orden de construcción

0. **Prueba de concepto** (desechable): autorizar con OAuth en modo producción,
   crear un evento con avisos de 30 y 0 minutos, confirmar que la notificación
   llega al celular de Ethian, y renovar el token pasados unos días. Si algo
   falla, se vuelve a este documento antes de seguir.
1. `_shared/google.ts` + secretos + script de autorización.
2. Tablas espejo, `gcal-sync` y cron.
3. Vistas y planificador leyendo la copia.
4. Herramientas de escritura y de cierre de semestre.
5. Resumen de la mañana con las fechas próximas.
6. Limpiar el semestre pasado de verdad, con Ethian.

## 7 · Pruebas

Como las actuales (`node --test`, sin red):
- de un evento de Google (con hora, todo el día o serie) a una fila de la copia;
- construcción de la RRULE para cada tipo de repetición;
- minutos de aviso por defecto;
- fechas de todo el día en Bogotá (sin correrse un día por UTC);
- selección de series para cerrar el semestre.

`gcal-sync` y las escrituras se prueban a mano contra un calendario de prueba
creado para eso.

## 8 · Decisiones que quedan al constructor

- Nombres exactos de columnas, índices y de la propiedad privada que marca lo
  creado por Rachel.
- Qué contexto y color mostrar para un evento de Google (por ejemplo, el color
  del calendario de origen).
- Redacción de los mensajes de confirmación.
- Paginación y reintentos ante límites de la API.
