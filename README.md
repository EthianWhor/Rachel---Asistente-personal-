# Rachel

Asistente personal con IA para el día a día de alguien que estudia y trabaja al
mismo tiempo. Vive en la nube y se habla con ella por Telegram.

No es una lista de tareas. Rachel conoce las clases y los turnos de su dueño, y
por eso puede responder la única pregunta que importa cuando se llevan tres
vidas a la vez: **¿me alcanza el tiempo?**

> *«El jueves no alcanza. Tienes 11 horas asignadas y 8 disponibles. Te propongo
> mover el informe del Trabajo B al sábado.»*

| Pieza | Qué es | Dónde vive |
|---|---|---|
| **El backend** | Postgres + cuatro Edge Functions + Gemini | Supabase (nube) |
| **Telegram** | conversación, resumen diario, recordatorios y botones | el bot |
| **Keepalive** | ping diario para que Supabase no pause el proyecto | GitHub Actions |

> La versión anterior —app móvil con Expo, orquestador local por Tailscale e
> ingesta bancaria con MacroDroid— se hizo para un taller y está guardada tal
> cual en la rama [`v1-taller`](../../tree/v1-taller).

---

## Hoja de ruta

- [ ] **Google Calendar.** Conectar los horarios de Google para limpiar el
      semestre pasado y sincronizar clases, turnos y eventos.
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

Y **tres secretos** que viven únicamente del lado del servidor, cargados con
`supabase secrets set`: `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_WEBHOOK_SECRET`.

**➡️ El paso a paso completo está en [docs/SETUP.md](docs/SETUP.md).**

---

## Qué hace

- **Entiende lenguaje natural.** *«Tengo un parcial de móvil el jueves, me toma
  como cinco horas y vale el treinta por ciento»* se convierte en una tarea bien
  formada, con fecha, duración y peso.
- **Planifica de verdad.** Coloca las tareas en los huecos reales entre clases y
  turnos, las trocea en bloques de 90 minutos y detecta cuándo algo no cabe.
- **Lleva el dinero.** Gastos, ingresos, cuentas, tarjetas con su fecha de corte
  y metas de ahorro. *«Gasté treinta mil en el almuerzo»* basta.
- **Lee facturas.** Con una foto del recibo saca el total, el comercio y la
  categoría. Si no está segura, la deja marcada para revisar.
- **Decide a quién preguntarle.** Un enrutador reparte cada frase entre los
  agentes de planeación y finanzas, y los combina cuando hace falta:
  *«¿me alcanza para salir el sábado?»* necesita mirar el dinero y la agenda.
- **Te persigue por Telegram.** Resumen cada mañana, aviso 10 minutos antes de
  cada bloque, alerta 24 h y 2 h antes de cada entrega. Con botones para marcar
  hecho o posponer.

## Cuánto cuesta

Cero. Cada pieza tiene capa gratuita permanente y ninguna pide tarjeta:

| Pieza | Servicio | Límite gratuito |
|---|---|---|
| Base de datos + backend | Supabase | 500 MB · 500 K invocaciones/mes |
| Cerebro conversacional | Google Gemini Flash | ~1500 peticiones/día |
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

Pega en el **SQL Editor** del dashboard, en orden, los archivos de
`supabase/migrations/` (del `0001` al `0008`) y luego `supabase/seed.sql`. O con
el CLI:

```powershell
supabase link --project-ref TU_PROJECT_REF
supabase db push
```

> `seed.sql` todavía trae el horario del semestre del taller. Se reemplazará por
> la sincronización con Google Calendar (ver hoja de ruta).

### 3 · Edge Functions

```powershell
supabase secrets set GEMINI_API_KEY="..."
supabase secrets set TELEGRAM_BOT_TOKEN="..."
supabase secrets set TELEGRAM_WEBHOOK_SECRET="..."

supabase functions deploy rachel-chat
supabase functions deploy rachel-plan
supabase functions deploy send-reminders
supabase functions deploy telegram-webhook --no-verify-jwt
```

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` ya están disponibles dentro de las
Edge Functions. `telegram-webhook` va sin JWT a propósito: Telegram no manda
uno, y la función está protegida por su propio `secret_token`.

### 4 · Telegram

Registra el webhook una sola vez y escríbele `/start` al bot: Rachel guarda tu
`chat_id` y ya sabe a dónde escribirte. Luego programa los recordatorios pegando
`supabase/cron.sql` en el SQL Editor. Detalle en [docs/SETUP.md](docs/SETUP.md)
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
                │  send-reminders                          │
                └───────────────────┬──────────────────────┘
                                    │
                    ┌───────────────┴───────────────┐
                    ▼                               ▼
            Google Gemini API                 Telegram Bot API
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

La misma separación aplica a las fechas:
[`events.ts`](supabase/functions/_shared/events.ts) calcula cuándo vuelve a
caer un cumpleaños o un pago mensual —y qué pasa con el 31 en febrero— sin
tocar la base ni el modelo.

### Tareas y fechas no son lo mismo

Una **tarea** consume horas y Rachel la reparte en bloques. Una **fecha** —un
cumpleaños, una cita, el arriendo— simplemente ocurre: avisa una semana antes,
el día anterior y esa misma mañana. Si además tiene hora, bloquea el hueco
igual que una clase, pero no gasta el tope diario de estudio.

### Estructura

```
.env.example    <- plantilla de credenciales; cópiala a .env.local
generar-secreto.ps1

supabase/       EL BACKEND
  migrations/     0001_schema · 0002_views · … · 0007_eventos · 0008_finanzas
  seed.sql        horarios de ejemplo (se reemplazará por Google Calendar)
  cron.sql        <- se pega a mano, lleva la service_role key
  functions/
    _shared/      planner · plan-service · events · event-service
                  agenda-visual · gemini · telegram · db · sanear
                  tools · tools-finanzas · agentes · extraccion
    rachel-chat · rachel-plan · telegram-webhook · send-reminders

docs/           SETUP · ARQUITECTURA · AGENTES
.github/        keepalive: mantiene despierto el proyecto gratuito de Supabase
```

## Comprobar que todo anda

```powershell
node --test supabase/functions/_shared/*_test.ts   # 51 pruebas, sin red
```

No tocan la red ni la base: corren aunque todavía no hayas configurado nada.

---

## Notas

**`rachel-chat`.** Es la puerta HTTP de la conversación (texto, audio o foto).
La usaba la app móvil; se conserva porque el canal de WhatsApp podrá reutilizar
la misma lógica.

**Seguridad.** Rachel corre en modo usuario único: RLS está activado pero las
políticas permiten al rol `anon`. Cualquiera con la URL del proyecto y la
`anon key` puede ver los datos. El paso a Supabase Auth está descrito al final
de [docs/SETUP.md](docs/SETUP.md).
