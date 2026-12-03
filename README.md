# Rachel

Asistente personal con IA para el día a día de alguien que estudia y trabaja al
mismo tiempo. Vive en la nube y se habla con ella por Telegram.

No es una lista de tareas. Rachel lee el Google Calendar de su dueño —clases,
turnos, citas— y por eso puede responder la única pregunta que importa cuando se llevan tres
vidas a la vez: **¿me alcanza el tiempo?**

> *«El jueves no alcanza. Tienes 11 horas asignadas y 8 disponibles. Te propongo
> mover el informe del Trabajo B al sábado.»*

| Pieza | Qué es | Dónde vive |
|---|---|---|
| **El backend** | Postgres + cinco Edge Functions + Gemini | Supabase (nube) |
| **Google Calendar** | la agenda de verdad: Rachel la lee y escribe en ella | la cuenta de Google |
| **Telegram** | conversación, resumen diario, recordatorios y botones | el bot |
| **Keepalive** | ping diario para que Supabase no pause el proyecto | GitHub Actions |

> La versión anterior —app móvil con Expo, orquestador local por Tailscale e
> ingesta bancaria con MacroDroid— se hizo para un taller y está guardada tal
> cual en la rama [`v1-taller`](../../tree/v1-taller).

---

## Hoja de ruta

- [x] **Google Calendar.** Rachel lee todo el calendario (espejo cada 15 min),
      crea eventos con los avisos de Google, carga el horario del semestre y
      cierra las series viejas con confirmación por botón.
- [ ] **Horario por foto.** Mandarle a Rachel la foto del horario nuevo de la
      universidad y que lo agende sola.
- [ ] **WhatsApp.** Un número de WhatsApp como segundo canal, además de
      Telegram.
- [ ] **Movilidad con TransMilenio.** Un agente nuevo que, al decirle «salgo
      de casa» o «salgo de la U», pregunte el destino y recomiende la ruta;
      responda «¿en cuánto pasa el B11 en tal estación?» con el feed en vivo
      (GTFS Realtime) y proponga alternativas si no alcanzas a llegar a tu
      próximo compromiso. Primero hay que verificar los feeds en horario de
      operación y el GTFS estático.
- [ ] **Noticias.** Resumen por Telegram de los temas que interesan
      (tecnología, juegos, Pokémon…), a partir del RSS de Google News y de
      sitios concretos. Gemini filtra y resume; no se repiten noticias ya
      enviadas.
- [ ] **Manga y manhwa.** Aviso cuando sale un capítulo nuevo de una serie que
      se sigue. Fuentes gratuitas sin clave: RSS de Webtoon (manhwa), API de
      MangaDex y API de MangaUpdates.
- [ ] **Llamadas por lo urgente.** Aviso escalonado: primero Telegram con
      botones; si no hay respuesta, una llamada de voz por Telegram con
      CallMeBot (gratuito, máximo 256 caracteres) que se repite hasta un tope.
- [ ] **Agente de secretaría (correo).** En pausa: el enrutador ya lo conoce,
      pero no tiene herramientas todavía.

---

## ⚠️ Este repositorio no trae credenciales

Está limpio a propósito. No hay claves de API, ni tokens, ni URLs de proyecto.

| Archivo | Qué le falta | ¿Se sube a git? |
|---|---|---|
| `.env.local` | todas las claves (se crea copiando `.env.example`) | **No**, está en `.gitignore` |
| `supabase/config.toml` | `project_id` (o lo pone solo `supabase link`) | Sí |

Y **seis secretos** que viven únicamente del lado del servidor, cargados con
`supabase secrets set`: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_WEBHOOK_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y
`GOOGLE_REFRESH_TOKEN`.

**➡️ El paso a paso completo está en [docs/SETUP.md](docs/SETUP.md).**

---

## Qué hace

- **Entiende lenguaje natural.** *«Tengo un parcial de móvil el jueves, me toma
  como cinco horas y vale el treinta por ciento»* se convierte en una tarea bien
  formada, con fecha, duración y peso.
- **Planifica de verdad.** Coloca las tareas en los huecos reales de tu Google
  Calendar, las trocea en bloques de 90 minutos y detecta cuándo algo no cabe.
- **Escribe en tu Google Calendar.** *«Agrégame el cumpleaños de Juan el 14 de
  marzo»* o *«recuérdame pagar el arriendo cada mes el 5»*: lo crea en Google
  con sus avisos, que suenan en tu celular.
- **Lleva el dinero.** Gastos, ingresos, cuentas, tarjetas con su fecha de corte
  y metas de ahorro. *«Gasté treinta mil en el almuerzo»* basta.
- **Lee facturas.** Con una foto del recibo saca el total, el comercio y la
  categoría. Si no está segura, la deja marcada para revisar.
- **Decide a quién preguntarle.** Un enrutador reparte cada frase entre los
  agentes de planeación y finanzas, y los combina cuando hace falta:
  *«¿me alcanza para salir el sábado?»* necesita mirar el dinero y la agenda.
- **Te persigue por Telegram.** Resumen cada mañana con lo de hoy y lo que se
  viene en la semana, aviso 10 minutos antes de cada bloque, alerta 24 h y 2 h
  antes de cada entrega. Con botones para marcar hecho o posponer.

## Cuánto cuesta

Cero. Cada pieza tiene capa gratuita permanente y ninguna pide tarjeta:

| Pieza | Servicio | Límite gratuito |
|---|---|---|
| Base de datos + backend | Supabase | 500 MB · 500 K invocaciones/mes |
| Cerebro conversacional | Google Gemini Flash | ~1500 peticiones/día |
| Agenda | Google Calendar API | 1 000 000 consultas/día |
| Mensajería | Telegram Bot API | sin límite práctico |
| Tareas programadas | pg_cron (dentro de Supabase) | incluido |
| Keepalive | GitHub Actions | 2000 min/mes |

---

## Arrancar

### 1 · Credenciales

```powershell
Copy-Item .env.example .env.local
```

Rellena `.env.local` siguiendo [docs/SETUP.md](docs/SETUP.md). Para el
`TELEGRAM_WEBHOOK_SECRET` hay un generador incluido:

```powershell
.\generar-secreto.ps1
```

### 2 · Base de datos

Sin `supabase login` ni contraseña de la base: las migraciones van por la API
de administración con el token de `.env.local`.

```powershell
node --env-file=.env.local scripts/supabase-sql.mjs (Get-ChildItem supabase/migrations/*.sql | Sort-Object Name | ForEach-Object FullName)
```

### 3 · Google Calendar y Edge Functions

Crea el cliente OAuth y autoriza una vez ([docs/SETUP.md](docs/SETUP.md) §4):

```powershell
node --env-file=.env.local scripts/google-autorizar.mjs
```

Luego carga los secretos y despliega las cinco funciones (`rachel-chat`,
`rachel-plan`, `send-reminders`, `gcal-sync`, `telegram-webhook`) con
`npx supabase@latest … --remote=TU_PROJECT_REF`. Los comandos exactos están en
SETUP §5 y §6.

### 4 · Telegram

Registra el webhook una sola vez y escríbele `/start` al bot: Rachel guarda tu
`chat_id` y ya sabe a dónde escribirte. Luego programa los recordatorios y el
refresco del calendario pegando `supabase/cron.sql` en el SQL Editor. Detalle en [docs/SETUP.md](docs/SETUP.md)
§7 y §8.

### 5 · Keepalive

En GitHub, *Settings → Secrets and variables → Actions*, crea `SUPABASE_URL` y
`SUPABASE_ANON_KEY`. El workflow `.github/workflows/keepalive.yml` despierta la
base una vez al día para que el plan gratuito no la pause.

---

## Cómo está armado

```
                ┌──────────────────────────────────────────┐
   Telegram ──▶ │         Supabase (nube)                  │
                │  PostgreSQL + RLS + pg_cron              │
                │  Edge Functions: rachel-chat ·           │
                │  rachel-plan · telegram-webhook ·        │
                │  send-reminders · gcal-sync              │
                └───────────────────┬──────────────────────┘
                                    │
             ┌──────────────────────┼──────────────────────┐
             ▼                      ▼                      ▼
     Google Gemini API      Google Calendar API     Telegram Bot API
```

El detalle está en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md). El reparto
entre agentes, en [docs/AGENTES.md](docs/AGENTES.md).

### La decisión que define el proyecto

**Rachel entiende con IA, pero calcula con código.**

Gemini traduce lenguaje natural a filas de la base de datos y redacta las
respuestas. El que arma la agenda es
[`planner.ts`](supabase/functions/_shared/planner.ts): TypeScript puro,
determinista, sin red. Los modelos de lenguaje razonan mal con aritmética de
horarios y cada replanificación gastaría cuota. Así el planificador sigue
funcionando cuando la cuota se agota.

La misma separación aplica al calendario:
[`gcal.ts`](supabase/functions/_shared/gcal.ts) decide en frío qué fila sale de
un evento de Google, qué regla de repetición se manda y qué avisos lleva, y se
prueba sin red.

### Tareas y fechas no son lo mismo

Una **tarea** consume horas y Rachel la reparte en bloques. Una **fecha** —un
cumpleaños, una cita, el arriendo— simplemente ocurre, y va a Google Calendar:
Google avisa en el celular y Rachel la incluye en el resumen de la mañana. Si
tiene hora, bloquea el hueco igual que una clase.

### Google Calendar es la agenda

Rachel no guarda su propia copia de las clases: lee el calendario de Google
(un espejo que se refresca cada 15 minutos) y escribe en él con la cuenta del
dueño. Cerrar las series del semestre pasado o borrar algo siempre pide
confirmación con un botón de Telegram, y cerrar no borra lo que ya pasó.

### Estructura

```
.env.example    <- plantilla de credenciales; cópiala a .env.local
generar-secreto.ps1

supabase/       EL BACKEND
  migrations/     0001_schema · … · 0008_finanzas · 0009_google_calendar · 0010_permisos
  seed.sql        ajustes y contextos personales (sus horarios ya no se leen)
  cron.sql        <- se pega a mano, lleva la service_role key
  functions/
    _shared/      planner · plan-service · event-service
                  gcal · google · gcal-service · tools-calendario
                  agenda-visual · gemini · telegram · db · sanear
                  tools · tools-finanzas · agentes · extraccion
    rachel-chat · rachel-plan · telegram-webhook · send-reminders · gcal-sync

scripts/        google-autorizar (OAuth una vez) · supabase-sql (migraciones sin login)

docs/           SETUP · ARQUITECTURA · AGENTES
.github/        keepalive: mantiene despierto el proyecto gratuito de Supabase
```

## Comprobar que todo anda

```powershell
node --test supabase/functions/_shared/*_test.ts   # 65 pruebas, sin red
```

No tocan la red ni la base: corren aunque todavía no hayas configurado nada.

---

## Notas

**`rachel-chat`.** Es la puerta HTTP de la conversación (texto, audio o foto).
La usaba la app móvil; se conserva porque el canal de WhatsApp podrá reutilizar
la misma lógica.

**Seguridad.** La `anon key` no puede leer ni escribir ninguna tabla (migración
`0010`); solo llamar `rachel_hoy()` para el keepalive. Todo el acceso a los
datos pasa por las Edge Functions. Detalle al final de
[docs/SETUP.md](docs/SETUP.md).
