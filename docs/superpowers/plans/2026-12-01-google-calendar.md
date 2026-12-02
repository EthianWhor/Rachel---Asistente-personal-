# Rachel ↔ Google Calendar · plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rachel escribe en el Google Calendar de Ethian (con sus notificaciones) y lee todo lo que hay ahí para planificar, mostrar la agenda y armar el resumen de la mañana.

**Architecture:** Google Calendar es la fuente de verdad. Una Edge Function (`gcal-sync`), llamada por pg_cron cada 15 min, relee la ventana [hoy−1, hoy+60] de todos los calendarios visibles y la reemplaza en la tabla espejo `gcal_ocurrencias`. Las vistas SQL y el planificador leen el espejo en lugar de `fixed_blocks` y `events`. Las herramientas nuevas del agente de planeación escriben en Google con OAuth de Ethian y refrescan el espejo al instante.

**Tech Stack:** Supabase (Postgres, Edge Functions en Deno, pg_cron + pg_net), Google Calendar API v3 por `fetch` (sin SDK), OAuth 2.0 con refresh token, Telegram Bot API, pruebas con `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-01-google-calendar-design.md`

## Global Constraints

- Costo 0: Google Calendar API, Supabase gratis, Gemini gratis. Nada de servidores propios.
- Zona horaria: `settings.timezone` (`America/Bogota`, UTC−5 todo el año).
- Ventana del espejo: desde hoy−1 día hasta hoy+60 días.
- Refresco: cada 15 minutos (`*/15 * * * *`).
- Permisos OAuth: `https://www.googleapis.com/auth/calendar.events` y `https://www.googleapis.com/auth/calendar.calendarlist.readonly`.
- Secretos: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`. Solo en `supabase secrets` y `.env.local`; nunca en el repo.
- Calendario de escritura: `primary`.
- Lo creado por Rachel lleva `extendedProperties.private.rachel = "1"`.
- Avisos por defecto: con hora → popup a 30 y 0 min; todo el día → popup a 300 min (el día anterior a las 19:00).
- Repeticiones: `no`, `diaria`, `semanal`, `quincenal`, `mensual`, `anual`, con fecha de fin opcional.
- Nunca se borra historial: cerrar una serie = ponerle `UNTIL`. Borrar o cerrar algo siempre pide confirmación con botones de Telegram.
- Rachel solo modifica eventos sin la marca `rachel` si Ethian nombra el evento explícitamente.
- Si la última sincronización correcta tiene más de 60 min, la agenda y el resumen lo dicen.
- `fixed_blocks` y `events` no se borran: dejan de leerse y de escribirse.

## Review Focus

1. **Evento de todo el día en Bogotá**: `2026-03-14` debe quedar como el 14 local, no correrse al 13 por UTC (prueba en Task 2).
2. **Serie con `UNTIL` ya puesta o con `COUNT`**: al cerrarla, la regla resultante debe tener un solo `UNTIL` y ningún `COUNT` (prueba en Task 2).
3. **Evento marcado como «disponible» en Google**: aparece en la agenda pero no ocupa tiempo para el planificador ni para la carga (prueba en Task 2 y verificación SQL en Task 3).
4. **Token revocado**: `gcal-sync` no vacía el espejo y avisa una sola vez, no cada 15 min (prueba en Task 2 para la decisión de avisar; verificación manual en Task 4).
5. **Botón de confirmación pulsado dos veces o tarde**: la segunda pulsación no repite la acción (verificación en Task 7 por estado de la propuesta).

---

## Mapa de archivos

| Archivo | Responsabilidad |
|---|---|
| `scripts/google-autorizar.mjs` (nuevo) | Script local de un solo uso: OAuth en el navegador → imprime el refresh token |
| `supabase/functions/_shared/gcal.ts` (nuevo) | **Puro**, sin red: mapear eventos de Google a filas, construir RRULE y cuerpos de evento, agrupar series, frescura |
| `supabase/functions/_shared/gcal_test.ts` (nuevo) | Pruebas de `gcal.ts` |
| `supabase/functions/_shared/google.ts` (nuevo) | Red: token, listar calendarios y eventos, crear, modificar, leer evento |
| `supabase/functions/_shared/gcal-service.ts` (nuevo) | Une `google.ts` + `gcal.ts` + base: `sincronizarCalendario()`, `refrescarSerie()`, lecturas del espejo |
| `supabase/functions/_shared/tools-calendario.ts` (nuevo) | Herramientas de escritura y propuestas para el agente de planeación |
| `supabase/functions/gcal-sync/index.ts` (nuevo) | Edge Function que llama el cron |
| `supabase/migrations/0009_google_calendar.sql` (nuevo) | Tablas espejo, RPC, vistas redefinidas |
| `supabase/functions/_shared/tools.ts` | Quitar las 4 herramientas de `events`, ajustar el prompt, añadir la nota de frescura en `consultar_agenda` |
| `supabase/functions/_shared/agentes.ts` | Añadir las herramientas de calendario al agente de planeación |
| `supabase/functions/_shared/plan-service.ts` | Ocupados desde Google en vez de `fixed_blocks` y `events` |
| `supabase/functions/_shared/event-service.ts` | `leerEventosOcupados()` lee `ocupa = true` |
| `supabase/functions/send-reminders/index.ts` | Quitar los avisos de `events`; resumen con los próximos 7 días y nota de frescura |
| `supabase/functions/telegram-webhook/index.ts` | Botones `gp` (confirmar) y `gx` (descartar propuesta) |
| `supabase/cron.sql`, `supabase/config.toml`, `.env.example`, `docs/SETUP.md`, `docs/ARQUITECTURA.md`, `README.md` | Configuración y documentación |

---

### Task 1: Autorización OAuth y prueba de concepto (gate)

**Files:**
- Create: `scripts/google-autorizar.mjs`
- Create: `supabase/functions/_shared/google.ts` (solo `obtenerAccessToken` por ahora)
- Modify: `.env.example` (sección «Google Calendar» con las tres variables vacías)

**Interfaces:**
- Produces: `obtenerAccessToken(): Promise<string>` en `google.ts`. Lee `Deno.env.get('GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'GOOGLE_REFRESH_TOKEN')` y hace POST a `https://oauth2.googleapis.com/token` con `grant_type=refresh_token`. Cachea el token en memoria hasta 60 s antes de `expires_in`. Si Google responde `invalid_grant`, lanza `ErrorGoogleAuth` (clase exportada).

- [ ] **Step 1: Escribir `scripts/google-autorizar.mjs`**
  - Node puro. Lee `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` de `--env-file=.env.local`.
  - Levanta un servidor en `http://127.0.0.1:53682` y abre la URL de consentimiento con `access_type=offline`, `prompt=consent` y los dos permisos de Global Constraints.
  - Recibe `code` en el callback, lo canjea en `/token` e imprime solo `GOOGLE_REFRESH_TOKEN=<valor>`.
  - Uso: `node --env-file=.env.local scripts/google-autorizar.mjs`.
- [ ] **Step 2: Implementar `obtenerAccessToken` y `ErrorGoogleAuth` en `google.ts`**
- [ ] **Step 3: Configuración manual en Google Cloud** (Ethian, con la guía del agente)
  - Crear el proyecto y activar la Calendar API.
  - Pantalla de consentimiento «Externo» → **Publicar app (producción)**.
  - Cliente OAuth de tipo «App de escritorio».
  - Correr el script y cargar los tres secretos con `supabase secrets set`.
- [ ] **Step 4: Prueba de concepto (desechable, no se commitea)**
  - Con un script temporal, crear en `primary` un evento dentro de 40 minutos con `reminders: { useDefault: false, overrides: [{method:'popup',minutes:30},{method:'popup',minutes:0}] }`.
  - Esperado: a Ethian le llegan **las dos notificaciones** de Google en el celular.
  - Repetir la obtención del token **3 días después** sin volver a autorizar. Esperado: funciona.
  - **Si cualquiera de las dos falla, detenerse y volver al diseño.**
- [ ] **Step 5: Commit**

```bash
git add scripts/google-autorizar.mjs supabase/functions/_shared/google.ts .env.example
git commit -m "feat(gcal): autorización OAuth y token de acceso"
```

---

### Task 2: Módulo puro `gcal.ts`

**Files:**
- Create: `supabase/functions/_shared/gcal.ts`
- Test: `supabase/functions/_shared/gcal_test.ts`

**Interfaces:**
- Produces (todas exportadas, sin imports de red ni de `npm:`):

```ts
export type Repetir = 'no' | 'diaria' | 'semanal' | 'quincenal' | 'mensual' | 'anual';

export interface EventoGoogle {           // subconjunto de la API v3
  id: string; recurringEventId?: string; status?: string;
  summary?: string; description?: string; transparency?: 'opaque' | 'transparent';
  start: { date?: string; dateTime?: string }; end: { date?: string; dateTime?: string };
  extendedProperties?: { private?: Record<string, string> };
}

export interface FilaOcurrencia {
  calendar_id: string; event_id: string; serie_id: string | null;
  titulo: string; descripcion: string | null;
  inicio: string; fin: string;            // ISO UTC
  todo_el_dia: boolean; ocupa: boolean; creado_por_rachel: boolean;
}

export interface EntradaEvento {
  titulo: string; descripcion?: string | null;
  fecha: string;                          // 'YYYY-MM-DD' local
  hora_inicio?: string | null;            // 'HH:MM'; null = todo el día
  duracion_min?: number | null;           // obligatoria si hay hora
  repetir?: Repetir; hasta?: string | null; // 'YYYY-MM-DD' local, inclusive
  avisos_min?: number[] | null;           // null = por defecto
}

export interface SerieResumen {
  serie_id: string; calendar_id: string; titulo: string;
  dia_semana: number; hora: string;        // local, 'HH:MM'
  proxima: string;                         // ISO de la próxima ocurrencia
  creado_por_rachel: boolean;
}

export function mapearEvento(ev: EventoGoogle, calendarId: string, tz: string): FilaOcurrencia | null;
export function construirRrule(repetir: Repetir, hasta: string | null, todoElDia: boolean, tz: string): string[];
export function avisosPorDefecto(todoElDia: boolean): number[];
export function construirCuerpoEvento(e: EntradaEvento, tz: string): Record<string, unknown>;
export function rruleConHasta(recurrence: string[], hasta: string, todoElDia: boolean, tz: string): string[];
export function agruparSeries(filas: FilaOcurrencia[], ahora: Date, tz: string): SerieResumen[];
export function notaDeFrescura(ultimaSyncOk: string | null, ahora: Date, tz: string): string | null;
export function debeAvisarFalla(avisoYaEnviado: boolean): boolean;
```

- [ ] **Step 1: Escribir las pruebas que fallan** (`TZ = 'America/Bogota'`, fechas fijas como en `events_test.ts`)

```ts
test('todo el día no se corre por UTC', () => {
  const f = mapearEvento({ id: 'a', start: { date: '2026-03-14' }, end: { date: '2026-03-15' } }, 'primary', TZ)!;
  assert.equal(f.inicio, '2026-03-14T05:00:00.000Z');
  assert.equal(f.fin, '2026-03-15T05:00:00.000Z');
  assert.equal(f.todo_el_dia, true);
  assert.equal(f.ocupa, false);
});
test('con hora y opaco ocupa; transparente no', () => {
  const base = { id: 'b', start: { dateTime: '2026-03-16T09:00:00-05:00' }, end: { dateTime: '2026-03-16T11:00:00-05:00' } };
  assert.equal(mapearEvento(base, 'primary', TZ)!.ocupa, true);
  assert.equal(mapearEvento({ ...base, transparency: 'transparent' }, 'primary', TZ)!.ocupa, false);
});
test('cancelado no se mapea', () => {
  assert.equal(mapearEvento({ id: 'c', status: 'cancelled', start: {}, end: {} }, 'primary', TZ), null);
});
test('marca de Rachel y serie', () => {
  const f = mapearEvento({ id: 'd_20260316', recurringEventId: 'd', summary: 'Redes',
    start: { dateTime: '2026-03-16T09:00:00-05:00' }, end: { dateTime: '2026-03-16T11:00:00-05:00' },
    extendedProperties: { private: { rachel: '1' } } }, 'primary', TZ)!;
  assert.equal(f.creado_por_rachel, true);
  assert.equal(f.serie_id, 'd');
  assert.equal(f.titulo, 'Redes');
});
test('sin título queda "(sin título)"', () => { /* summary ausente → '(sin título)' */ });

test('RRULE por tipo', () => {
  assert.deepEqual(construirRrule('no', null, false, TZ), []);
  assert.deepEqual(construirRrule('diaria', null, false, TZ), ['RRULE:FREQ=DAILY']);
  assert.deepEqual(construirRrule('semanal', null, false, TZ), ['RRULE:FREQ=WEEKLY']);
  assert.deepEqual(construirRrule('quincenal', null, false, TZ), ['RRULE:FREQ=WEEKLY;INTERVAL=2']);
  assert.deepEqual(construirRrule('mensual', null, false, TZ), ['RRULE:FREQ=MONTHLY']);
  assert.deepEqual(construirRrule('anual', null, true, TZ), ['RRULE:FREQ=YEARLY']);
});
test('UNTIL: con hora va en UTC al final del día local; todo el día va como fecha', () => {
  assert.deepEqual(construirRrule('semanal', '2027-06-30', false, TZ), ['RRULE:FREQ=WEEKLY;UNTIL=20270701T045959Z']);
  assert.deepEqual(construirRrule('anual', '2030-03-14', true, TZ), ['RRULE:FREQ=YEARLY;UNTIL=20300314']);
});
test('avisos por defecto', () => {
  assert.deepEqual(avisosPorDefecto(false), [30, 0]);
  assert.deepEqual(avisosPorDefecto(true), [300]);
});
test('cuerpo de evento con hora', () => {
  const b = construirCuerpoEvento({ titulo: 'Redes', fecha: '2027-01-25', hora_inicio: '09:00', duracion_min: 120, repetir: 'semanal', hasta: '2027-05-28' }, TZ) as any;
  assert.deepEqual(b.start, { dateTime: '2027-01-25T09:00:00', timeZone: TZ });
  assert.deepEqual(b.end, { dateTime: '2027-01-25T11:00:00', timeZone: TZ });
  assert.deepEqual(b.recurrence, ['RRULE:FREQ=WEEKLY;UNTIL=20270529T045959Z']);
  assert.deepEqual(b.reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }, { method: 'popup', minutes: 0 }] });
  assert.deepEqual(b.extendedProperties, { private: { rachel: '1' } });
});
test('cuerpo de evento de todo el día', () => {
  const b = construirCuerpoEvento({ titulo: 'Cumpleaños de Juan', fecha: '2027-03-14', repetir: 'anual' }, TZ) as any;
  assert.deepEqual(b.start, { date: '2027-03-14' });
  assert.deepEqual(b.end, { date: '2027-03-15' });
  assert.deepEqual(b.reminders.overrides, [{ method: 'popup', minutes: 300 }]);
});
test('cerrar serie: reemplaza UNTIL/COUNT existentes y conserva el resto', () => {
  assert.deepEqual(rruleConHasta(['RRULE:FREQ=WEEKLY;BYDAY=MO'], '2026-11-30', false, TZ), ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261201T045959Z']);
  assert.deepEqual(rruleConHasta(['RRULE:FREQ=WEEKLY;COUNT=10;BYDAY=MO'], '2026-11-30', false, TZ), ['RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261201T045959Z']);
  assert.deepEqual(rruleConHasta(['EXDATE;TZID=America/Bogota:20261005T090000', 'RRULE:FREQ=WEEKLY;UNTIL=20270101T000000Z'], '2026-11-30', false, TZ),
    ['EXDATE;TZID=America/Bogota:20261005T090000', 'RRULE:FREQ=WEEKLY;UNTIL=20261201T045959Z']);
});
test('agruparSeries: una fila por serie futura ocupada, ordenada por día y hora', () => { /* 3 ocurrencias de 'd' (lunes 09:00) + 1 suelta + 1 serie transparente → 1 SerieResumen {dia_semana:1, hora:'09:00'} */ });
test('frescura', () => {
  const ahora = new Date('2026-12-02T15:00:00Z');
  assert.equal(notaDeFrescura('2026-12-02T14:30:00Z', ahora, TZ), null);
  assert.equal(notaDeFrescura('2026-12-02T13:30:00Z', ahora, TZ), 'Ojo: tu calendario no se actualiza desde las 08:30.');
  assert.equal(notaDeFrescura(null, ahora, TZ), 'Ojo: tu calendario todavía no se ha sincronizado.');
});
test('la falla se avisa una sola vez', () => {
  assert.equal(debeAvisarFalla(false), true);
  assert.equal(debeAvisarFalla(true), false);
});
```

- [ ] **Step 2: Correr y ver que fallan**

Run: `node --test supabase/functions/_shared/gcal_test.ts` (desde la raíz del repo)
Expected: FAIL, `Cannot find module './gcal.ts'`.

- [ ] **Step 3: Implementar `gcal.ts`**
  - Fecha local → instante: reutilizar `aInstante` y `fechaLocal` de `planner.ts`. No duplicar la conversión.
  - `mapearEvento`: `fin` de todo el día = `end.date` (exclusivo) a medianoche local.
  - `agruparSeries`: solo filas con `serie_id`, `ocupa = true` e `inicio > ahora`; `dia_semana` y `hora` de la primera ocurrencia futura.
- [ ] **Step 4: Correr todas las pruebas**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS. Las 51 anteriores más las nuevas, 0 fallos.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/gcal.ts supabase/functions/_shared/gcal_test.ts
git commit -m "feat(gcal): módulo puro de mapeo, RRULE y avisos"
```

---

### Task 3: Migración 0009 · espejo y vistas

**Files:**
- Create: `supabase/migrations/0009_google_calendar.sql`

**Interfaces:**
- Produces:
  - Tabla `gcal_ocurrencias` con las columnas de `FilaOcurrencia` + `id uuid pk`, `actualizado timestamptz default now()`, `unique (calendar_id, event_id)`, índice en `inicio`.
  - Tabla `gcal_estado` de fila única (`id boolean primary key default true check (id)`, `ultima_sync_ok timestamptz`, `error text`, `aviso_enviado boolean not null default false`), con la fila insertada.
  - Tabla `gcal_propuestas` (`id uuid pk`, `accion text check (accion in ('cerrar','borrar'))`, `payload jsonb not null`, `estado text not null default 'pendiente' check (estado in ('pendiente','aplicada','descartada','fallida'))`, `creada timestamptz default now()`).
  - Función `gcal_reemplazar(p_calendar_id text, p_desde timestamptz, p_hasta timestamptz, p_filas jsonb) returns int`. En una sola transacción: borra las filas de ese calendario con `inicio` en `[p_desde, p_hasta)`, inserta `p_filas` y devuelve cuántas insertó.
  - Función `gcal_reemplazar_serie(p_calendar_id text, p_serie_id text, p_filas jsonb) returns int`: lo mismo, por `serie_id` (o por `event_id = p_serie_id` si es un evento suelto).
  - `v_agenda_horizonte` y `v_agenda_hoy` recreadas (`drop view ... cascade` y `create`) con **una columna más al final, `ocupa boolean`**. Las ramas de `fixed_blocks` y `events` se reemplazan por una rama desde `gcal_ocurrencias`:
    - `origen = 'evento'`, `ref_id = null`, `contexto = 'Calendario'`, `color = '#F59E0B'`, `estado = 'confirmado'`.
    - `minutos` = 0 si `todo_el_dia`, si no la duración.
    - `dia` = día local de `inicio`. Un evento de varios días aparece solo en su primer día.
  - `v_carga_semanal`: los CTE `fijas` y `eventos` se reemplazan por uno solo, con la suma de horas de `ocupa = true` del día local.
  - `v_tareas_en_riesgo`: la subconsulta de `fixed_blocks` en `libre` se reemplaza por los minutos de `ocupa = true` de ese día local.
  - RLS, `grant` y realtime iguales que en 0007 para las tablas nuevas. Grants de las vistas recreadas como en 0005 y 0007.

- [ ] **Step 1: Escribir la migración**
- [ ] **Step 2: Aplicarla en Supabase** (SQL Editor o `supabase db push`)
- [ ] **Step 3: Verificar con datos de mentira** (SQL Editor; borrar al final)

```sql
select gcal_reemplazar('prueba', now() - interval '1 day', now() + interval '60 days', jsonb_build_array(
  jsonb_build_object('calendar_id','prueba','event_id','x1','serie_id',null,'titulo','ZZ ocupado','descripcion',null,
    'inicio', (rachel_hoy() + time '15:00') at time zone rachel_tz(), 'fin', (rachel_hoy() + time '17:00') at time zone rachel_tz(),
    'todo_el_dia',false,'ocupa',true,'creado_por_rachel',false),
  jsonb_build_object('calendar_id','prueba','event_id','x2','serie_id',null,'titulo','ZZ disponible','descripcion',null,
    'inicio', (rachel_hoy() + time '18:00') at time zone rachel_tz(), 'fin', (rachel_hoy() + time '19:00') at time zone rachel_tz(),
    'todo_el_dia',false,'ocupa',false,'creado_por_rachel',false)));
select titulo, minutos, ocupa from v_agenda_hoy where titulo like 'ZZ%';   -- 2 filas: 120/true y 60/false
select horas_fijas from v_carga_semanal where es_hoy;                      -- 2.0 (solo la ocupada)
delete from gcal_ocurrencias where calendar_id = 'prueba';
```

Expected: los valores de los comentarios.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/0009_google_calendar.sql
git commit -m "feat(gcal): tablas espejo y vistas sobre Google Calendar"
```

---

### Task 4: Sincronización (`gcal-sync`)

**Files:**
- Modify: `supabase/functions/_shared/google.ts`
- Create: `supabase/functions/_shared/gcal-service.ts`
- Create: `supabase/functions/gcal-sync/index.ts`
- Modify: `supabase/config.toml` (`[functions.gcal-sync] verify_jwt = true`)
- Modify: `supabase/cron.sql` (job `rachel-gcal`, `*/15 * * * *`, mismo patrón que `rachel-recordatorios`, URL `/functions/v1/gcal-sync`)

**Interfaces:**
- Consumes: `obtenerAccessToken`, `ErrorGoogleAuth` (Task 1); `mapearEvento`, `debeAvisarFalla`, `EventoGoogle`, `FilaOcurrencia` (Task 2); `gcal_reemplazar`, `gcal_reemplazar_serie`, `gcal_estado` (Task 3); `enviarMensaje` y `leerAjustes` (existentes).
- Produces en `google.ts`:
  - `listarCalendarios(): Promise<{ id: string; summary: string }[]>`: `calendarList`, solo los `selected !== false`.
  - `listarEventos(calendarId: string, desde: string, hasta: string): Promise<EventoGoogle[]>`: `singleEvents=true`, `maxResults=2500`, sigue `nextPageToken`.
  - `listarInstancias(calendarId: string, eventId: string, desde: string, hasta: string): Promise<EventoGoogle[]>`: `events/{id}/instances`.
  - `leerEvento(calendarId: string, eventId: string): Promise<EventoGoogle & { recurrence?: string[] }>`
  - `crearEvento(calendarId: string, cuerpo: Record<string, unknown>): Promise<EventoGoogle>`
  - `modificarEvento(calendarId: string, eventId: string, cambios: Record<string, unknown>): Promise<EventoGoogle>`: `PATCH`.
  - `borrarEvento(calendarId: string, eventId: string): Promise<void>`
  - Un 401 o `invalid_grant` lanza `ErrorGoogleAuth`; otros errores lanzan `Error` con el estado HTTP.
- Produces en `gcal-service.ts`:
  - `sincronizarCalendario(sb: SupabaseClient): Promise<{ calendarios: number; filas: number }>`
    - Ventana `[ahora−1d, ahora+60d]`. Por calendario: `listarEventos` → `mapearEvento` → `gcal_reemplazar`.
    - Si todo sale bien: `ultima_sync_ok = now()`, `error = null`, `aviso_enviado = false`.
    - Ante `ErrorGoogleAuth`: guarda `error`, **no toca el espejo** y, si `debeAvisarFalla(aviso_enviado)`, manda por Telegram `⚠️ Perdí el acceso a tu Google Calendar. Para reconectarlo: node --env-file=.env.local scripts/google-autorizar.mjs y luego supabase secrets set GOOGLE_REFRESH_TOKEN=…`, y pone `aviso_enviado = true`.
  - `refrescarSerie(sb: SupabaseClient, calendarId: string, eventId: string): Promise<void>`: `listarInstancias` (o `leerEvento` si no es serie) → `gcal_reemplazar_serie`.
  - `leerEstadoSync(sb: SupabaseClient): Promise<{ ultima_sync_ok: string | null; error: string | null }>`
- `gcal-sync/index.ts`: `admin()` → `sincronizarCalendario` → `json(resultado)`. Ante error, 500 con el mensaje.

- [ ] **Step 1: Implementar las funciones de red en `google.ts`**
- [ ] **Step 2: Implementar `gcal-service.ts` y `gcal-sync/index.ts`**
- [ ] **Step 3: Desplegar y probar a mano**

Run: `supabase functions deploy gcal-sync` y después invocarla con la `service_role` (como en SETUP.md §6).
Expected: `{ "calendarios": N, "filas": M }` con M > 0, y las clases actuales de Ethian visibles en `select titulo, inicio from gcal_ocurrencias order by inicio limit 20`.

- [ ] **Step 4: Probar el token revocado**
  - Poner un `GOOGLE_REFRESH_TOKEN` falso e invocar dos veces.
  - Esperado: el espejo conserva sus filas, llega **un solo** mensaje de Telegram y `gcal_estado.error` queda lleno.
  - Restaurar el token real.
- [ ] **Step 5: Programar el cron** (pegar el bloque nuevo de `cron.sql` en el SQL Editor) y confirmar en `cron.job_run_details` una ejecución con éxito.
- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/google.ts supabase/functions/_shared/gcal-service.ts supabase/functions/gcal-sync supabase/config.toml supabase/cron.sql
git commit -m "feat(gcal): sincronización del espejo cada 15 minutos"
```

---

### Task 5: El planificador y la agenda leen Google

**Files:**
- Modify: `supabase/functions/_shared/event-service.ts:50-68` (`leerEventosOcupados`)
- Modify: `supabase/functions/_shared/plan-service.ts:24-45` (`generarPlan`)
- Modify: `supabase/functions/_shared/tools.ts` (`consultar_agenda`, ~línea 1234)
- Modify: `supabase/functions/_shared/agenda-visual.ts` (solo si hace falta el campo `ocupa` en `FilaAgenda`)

**Interfaces:**
- Consumes: columna `ocupa` de `v_agenda_horizonte` (Task 3); `leerEstadoSync` (Task 4); `notaDeFrescura` (Task 2).
- Produces: `leerEventosOcupados(sb)` con la misma firma, filtrando `.eq('ocupa', true)` en vez de `.gt('minutos', 0)`. `generarPlan` pasa `bloquesFijos: []`.

- [ ] **Step 1: Cambiar `leerEventosOcupados` y `generarPlan`**
  - `leerBloquesFijos` se queda en `db.ts` sin uso; se borra si ya no lo importa nadie.
- [ ] **Step 2: `consultar_agenda` añade `nota_calendario`** con `notaDeFrescura(...)` cuando no es null, para que el modelo la diga.
- [ ] **Step 3: Pruebas**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS. Si `planner_test.ts` dependía de `bloquesFijos`, sigue pasando, porque el planificador no cambió.

- [ ] **Step 4: Verificación real**
  - Redesplegar `telegram-webhook` y `rachel-plan`.
  - Por Telegram: «¿qué tengo mañana?» → aparecen las clases de Google.
  - «planifica la semana» → ningún bloque sugerido pisa una clase de Google.
- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared
git commit -m "feat(gcal): planificador y agenda sobre el espejo de Google"
```

---

### Task 6: Herramientas para escribir en el calendario

**Files:**
- Create: `supabase/functions/_shared/tools-calendario.ts`
- Modify: `supabase/functions/_shared/tools.ts`
  - Quitar `crear_evento`, `listar_eventos`, `actualizar_evento` y `borrar_evento` (líneas ~941-1232) y los imports que queden sin uso.
  - Reescribir las líneas 120-137 del prompt de planeación para que apunten a las herramientas nuevas, con esta regla: «lo que ocurre en una fecha o se repite va al calendario de Google; lo que consume horas de estudio es tarea».
- Modify: `supabase/functions/_shared/agentes.ts` (en `componer`, para `planeacion`: `herramientas.push(...crearHerramientasCalendario(sb, tz))`)

**Interfaces:**
- Consumes: `construirCuerpoEvento`, `EntradaEvento`, `Repetir` (Task 2); `crearEvento`, `modificarEvento`, `leerEvento` (Task 4); `refrescarSerie` (Task 4).
- Produces: `crearHerramientasCalendario(sb: SupabaseClient, tz: string): Herramienta[]` con:

| Herramienta | Parámetros (JSON Schema) | Devuelve |
|---|---|---|
| `crear_evento_calendario` | `titulo`, `fecha`, `hora_inicio?`, `duracion_min?`, `repetir?` (enum de `Repetir`), `hasta?`, `avisos_min?` (array de enteros 0-40320), `descripcion?` | `{ ok, event_id, resumen }` |
| `cargar_horario` | `clases`: array de `{ titulo, dia_semana (0-6), hora_inicio, hora_fin }`; `desde`, `hasta` (fechas del semestre) | `{ ok, creadas, fallidas }` |
| `listar_calendario` | `desde`, `hasta` (fechas locales; máximo 60 días) | ocurrencias del espejo con hora local, `todo_el_dia`, `creado_por_rachel` |
| `modificar_evento_calendario` | `event_id`, `serie?` (bool: toda la serie), `cambios` (mismos campos que crear, todos opcionales), `nombrado_explicitamente?` (bool) | `{ ok }` o `{ ok:false, motivo }` |

  - `cargar_horario` crea **una serie semanal por clase**. La primera fecha es la del primer día `dia_semana` ≥ `desde`; la duración sale de `hora_fin − hora_inicio`.
  - `modificar_evento_calendario` rechaza con `motivo: 'no_creado_por_rachel'` si el evento no tiene la marca y el modelo no puso `nombrado_explicitamente: true`. Ese parámetro booleano se documenta en la descripción: «solo si Ethian nombró este evento en su frase».
  - Toda escritura correcta llama a `refrescarSerie` antes de devolver. Si Google falla, devuelve `{ ok:false, motivo: <mensaje> }`; nunca `ok:true`.

- [ ] **Step 1: Implementar `tools-calendario.ts` y conectarlo en `agentes.ts`**
- [ ] **Step 2: Limpiar `tools.ts` y el prompt**
- [ ] **Step 3: Pruebas**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS. Si alguna prueba usaba las herramientas de `events`, se borra con ellas.

- [ ] **Step 4: Verificación real por Telegram**, sobre un calendario de prueba o con títulos `ZZ` que se borran al final
  - «agrégame el cumpleaños de ZZ Juan el 14 de marzo» → evento anual de todo el día, aviso a 300 min, visible en Google.
  - «recuérdame ZZ pagar el arriendo cada mes el 5 a las 8 am» → serie mensual con avisos a 30 y 0 min.
  - «agrégame ZZ gimnasio cada quince días los sábados a las 10» → `INTERVAL=2`.
  - Justo después, «¿qué tengo el 14 de marzo?» lo muestra, sin esperar al cron.
- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared
git commit -m "feat(gcal): herramientas para crear y modificar eventos en Google"
```

---

### Task 7: Propuestas con confirmación (cerrar el semestre y borrar)

**Files:**
- Modify: `supabase/functions/_shared/tools-calendario.ts`
- Modify: `supabase/functions/telegram-webhook/index.ts` (en `manejarBoton`, nuevos `case 'gp'` y `case 'gx'`)
- Modify: `supabase/functions/_shared/gcal-service.ts` (`aplicarPropuesta`)

**Interfaces:**
- Consumes: `agruparSeries`, `rruleConHasta` (Task 2); `leerEvento`, `modificarEvento`, `borrarEvento` (Task 4); `gcal_propuestas` (Task 3); `enviarMensaje`, `Boton` (`telegram.ts`); `settings.telegram_chat_id` vía `leerAjustes`.
- Produces:
  - Herramienta `series_activas`: sin parámetros. Devuelve `agruparSeries(...)` de las ocurrencias del espejo, para que el modelo muestre las candidatas.
  - Herramienta `proponer_cerrar_series`: `serie_ids: string[]` y `ultimo_dia: string` (fecha local inclusive). Inserta en `gcal_propuestas` (`accion='cerrar'`, `payload={serie_ids, calendar_id, ultimo_dia}`) y manda por Telegram la lista con dos botones: `{texto:'✅ Cerrar', dato:'gp:<id>'}` y `{texto:'✖️ Cancelar', dato:'gx:<id>'}`. Devuelve `{ ok, propuesta_id, enviada: true }`.
  - Herramienta `proponer_borrar_evento`: `event_id`, `serie?`. Misma mecánica con `accion='borrar'`.
  - `aplicarPropuesta(sb: SupabaseClient, id: string): Promise<string>`
    - Si la propuesta no está `pendiente`, devuelve `'Eso ya se había hecho'` sin tocar Google.
    - `cerrar`: por serie, `leerEvento` → `modificarEvento(..., { recurrence: rruleConHasta(...) })` → `refrescarSerie`.
    - `borrar`: `borrarEvento` → `refrescarSerie`.
    - Marca `aplicada`, o `fallida` si algo falla, y devuelve el texto de confirmación.
  - `gp:<id>` → `aplicarPropuesta`. `gx:<id>` → `estado='descartada'` (solo si estaba `pendiente`).

- [ ] **Step 1: Implementar las herramientas, `aplicarPropuesta` y los botones**
- [ ] **Step 2: Pruebas**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS.

- [ ] **Step 3: Verificación real** con una serie `ZZ` semanal de prueba
  - «cierra ZZ clase de prueba, la última fue el viernes» → llega el mensaje con botones.
  - ✅ → en Google la serie termina ese viernes y las ocurrencias pasadas siguen ahí.
  - Pulsar ✅ otra vez → «Eso ya se había hecho».
  - «borra ZZ clase de prueba» → botones → ✅ → desaparece de Google y del espejo.
- [ ] **Step 4: Commit**

```bash
git add supabase/functions
git commit -m "feat(gcal): cerrar series y borrar con confirmación por Telegram"
```

---

### Task 8: Resumen de la mañana y fin de los avisos de `events`

**Files:**
- Modify: `supabase/functions/send-reminders/index.ts`
  - Quitar la llamada a `sincronizarAvisosDeEventos` (línea ~38) y su import.
  - En `redactarResumen`: añadir la nota de frescura y la sección de próximos días.
- Modify: `supabase/functions/_shared/gcal-service.ts` (`leerProximasFechas`)

**Interfaces:**
- Consumes: `notaDeFrescura` (Task 2); `leerEstadoSync` (Task 4); `gcal_ocurrencias` (Task 3).
- Produces: `leerProximasFechas(sb: SupabaseClient, tz: string, dias = 7): Promise<{ dia: string; titulo: string; hora: string | null }[]>`, con las ocurrencias desde mañana hasta hoy+`dias` (locales), ordenadas.

- [ ] **Step 1: Implementar**
  - Bloque `📆 <b>Próximos días</b>` con `  · jue 4 · Cumpleaños de Juan`. Si hay hora, va tras el día: `  · vie 5 · 08:00 Pagar arriendo`. Máximo 8 líneas.
  - Si `notaDeFrescura` no es null, va como primera línea después del saludo.
  - Los `📅 Hoy:` existentes siguen saliendo de `v_agenda_hoy` (`origen='evento'` y `minutos=0`), sin cambios.
- [ ] **Step 2: Pruebas**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS.

- [ ] **Step 3: Verificación real**
  - Redesplegar `send-reminders`.
  - Forzar el resumen (borrar el `resumen_diario` de hoy en `reminders` e invocar la función).
  - Esperado: llega con la agenda de Google de hoy y los próximos 7 días, y no se crean filas nuevas `evento_*` en `reminders`.
- [ ] **Step 4: Commit**

```bash
git add supabase/functions
git commit -m "feat(gcal): resumen con próximas fechas; Google avisa lo del calendario"
```

---

### Task 9: Documentación y limpieza del semestre

**Files:**
- Modify: `docs/SETUP.md`: sección nueva «Google Calendar»: proyecto, consentimiento **publicado en producción**, cliente de escritorio, script y secretos. Añadirla a la checklist.
- Modify: `docs/ARQUITECTURA.md`: topología con `gcal-sync` y Google Calendar API; tablas nuevas en el modelo de datos; quién avisa qué (tabla de la §5.5 del diseño).
- Modify: `README.md`: marcar «Google Calendar» como hecho en la hoja de ruta; `gcal-sync` en la estructura y en el deploy; secretos nuevos.

- [ ] **Step 1: Actualizar la documentación**
- [ ] **Step 2: Verificación final**

Run: `node --test supabase/functions/_shared/*_test.ts`
Expected: PASS, 0 fallos.

- [ ] **Step 3: Limpieza real con Ethian** (por Telegram, en vivo)
  - «muéstrame las series activas» → identificar las del semestre pasado.
  - «ciérralas, la última clase fue el …» → confirmar con el botón.
  - Revisar en Google que ya no aparecen en las semanas siguientes y que el historial sigue.
- [ ] **Step 4: Commit**

```bash
git add docs README.md
git commit -m "docs: Google Calendar en setup, arquitectura y README"
```
