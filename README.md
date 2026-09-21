# Rachel

Asistente personal con IA para alguien que estudia y trabaja al mismo tiempo.
Una app móvil con interfaz de voz, un bot de Telegram que persigue, y un
planificador que sabe cuándo no alcanza el tiempo.

No es una lista de tareas. Rachel conoce las clases y los turnos de su dueño, y
por eso puede responder la única pregunta que importa cuando se llevan tres
vidas a la vez: **¿me alcanza el tiempo?**

> *«El jueves no alcanza. Tienes 11 horas asignadas y 8 disponibles. Te propongo
> mover el informe del Trabajo B al sábado.»*

Son tres piezas:

| Pieza | Qué es | Dónde vive |
|---|---|---|
| **La app** | React Native sobre Expo Go: orbe, voz y cámara | el celular |
| **El backend** | Postgres + cuatro Edge Functions + Gemini | Supabase (nube) |
| **Telegram** | resumen diario, recordatorios y botones | el bot |

Y una cuarta opcional: un **orquestador local** en Node que corre en el PC y al
que la app llega por Tailscale. Sirve para la ingesta bancaria automática. Sin
él, Rachel funciona completa contra la nube.

---

## ⚠️ Antes que nada: este repositorio no trae credenciales

Está limpio a propósito. No hay claves de API, ni tokens, ni URLs de proyecto:
quien lo descargue pone **las suyas** y Rachel arranca contra su propia
infraestructura.

Son exactamente **tres sitios** donde van tus datos. Ninguno viene relleno:

| Archivo | Qué le falta | ¿Se sube a git? |
|---|---|---|
| `.env.local` | todas las claves (se crea copiando `.env.example`) | **No**, está en `.gitignore` |
| `Version movil/src/config.js` | `supabaseUrl` y `supabaseAnonKey` | Sí — solo lleva la `anon key`, que es pública por diseño |
| `supabase/config.toml` | `project_id` (o lo pone solo `supabase link`) | Sí |

Y **tres secretos** que viven únicamente del lado del servidor, cargados con
`supabase secrets set` y nunca dentro de un archivo del repo:
`GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`.

> **Regla de oro:** si la clave de Gemini, la `service_role key` o el token de
> Telegram aparecen alguna vez en el tráfico de la app, hay un bug. La app solo
> habla con Postgres y con las Edge Functions; todo lo que necesita un secreto
> pasa por el servidor.

**➡️ El paso a paso completo está en [docs/SETUP.md](docs/SETUP.md).** Son tres
cuentas gratuitas y unos 30 minutos.

---

## Qué hace

- **Interfaz de voz.** Un orbe estilo Jarvis que reacciona a tu voz de verdad:
  la onda se dibuja con el nivel real del micrófono, no es una animación de
  adorno.
- **Entiende lenguaje natural.** *«Tengo un parcial de móvil el jueves, me toma
  como cinco horas y vale el treinta por ciento»* se convierte en una tarea bien
  formada, con fecha, duración y peso.
- **Planifica de verdad.** Coloca las tareas en los huecos reales entre clases y
  turnos, las trocea en bloques de 90 minutos y detecta cuándo algo no cabe.
- **Lleva el dinero.** Gastos, ingresos, cuentas, tarjetas con su fecha de corte
  y metas de ahorro. *«Gasté treinta mil en el almuerzo»* basta.
- **Lee facturas.** Le tomas una foto al recibo y saca el total, el comercio y
  la categoría. Si no está segura, la deja marcada para revisar.
- **Registra sola lo que pagas.** La notificación del banco llega al servidor,
  se interpreta y se guarda sin que toques el teléfono. Si la misma llega dos
  veces, no se duplica.
- **Decide a quién preguntarle.** Un orquestador reparte cada frase entre tres
  agentes —planeación, finanzas y secretaría— y los combina cuando hace falta:
  *«¿me alcanza para salir el sábado?»* necesita mirar el dinero y la agenda.
- **Te persigue por Telegram.** Resumen cada mañana, aviso 10 minutos antes de
  cada bloque, alerta 24 h y 2 h antes de cada entrega. Con botones para marcar
  hecho o posponer sin abrir la app.

## Cuánto cuesta

Cero. Cada pieza tiene capa gratuita permanente, no prueba temporal, y ninguna
pide tarjeta de crédito:

| Pieza | Servicio | Límite gratuito |
|---|---|---|
| Base de datos + backend | Supabase | 500 MB · 500 K invocaciones/mes |
| Cerebro conversacional | Google Gemini Flash | ~1500 peticiones/día |
| Voz a texto | Gemini (el mismo audio, misma cuota) | incluido |
| Mensajería | Telegram Bot API | sin límite práctico |
| Tareas programadas | pg_cron (dentro de Supabase) | incluido |
| La app en el celular | Expo Go | gratis, sin compilar ni firmar |
| Keepalive | GitHub Actions | 2000 min/mes |
| Red privada | Tailscale | 100 dispositivos en el plan personal |
| Servidor propio | El portátil | ya estaba encendido |
| Ingesta bancaria | MacroDroid | 5 macros; hace falta una |

WhatsApp quedó descartado a propósito: Meta cobra por plantilla cada mensaje
proactivo fuera de la ventana de 24 h, que es justo lo que es un recordatorio.

---

## Arrancar

### 0 · Requisitos

- **Node 20+** en el PC, para levantar Expo.
- **Expo Go** en el celular (Play Store / App Store). No hay que compilar nada.
- Opcional: el **CLI de Supabase** (un solo ejecutable, no necesita Node) para
  desplegar por línea de comandos en vez de pegar en el dashboard.

### 1 · Credenciales

```powershell
Copy-Item .env.example .env.local   # bash: cp .env.example .env.local
```

Rellena `.env.local` siguiendo [docs/SETUP.md](docs/SETUP.md) — tres cuentas,
unos 30 minutos. Para el `TELEGRAM_WEBHOOK_SECRET` hay un generador incluido:

```powershell
.\generar-secreto.ps1
```

### 2 · Base de datos

Pega el contenido de estos archivos en el **SQL Editor** del dashboard, en orden:

```
supabase/migrations/0001_schema.sql
supabase/migrations/0002_views.sql
supabase/migrations/0003_ventana_agenda.sql
supabase/migrations/0004_limpiar_al_completar.sql
supabase/migrations/0005_fecha_inicio.sql
supabase/migrations/0006_origen_movil.sql
supabase/migrations/0007_eventos.sql
supabase/migrations/0008_finanzas.sql
supabase/seed.sql          <- edítalo antes con TUS horarios reales
```

O con el CLI, si lo instalaste:

```powershell
supabase link --project-ref TU_PROJECT_REF
supabase db push
```

> `seed.sql` trae de ejemplo el horario del autor: seis materias y tres
> trabajos. Cámbialo por el tuyo antes de ejecutarlo, o Rachel planificará
> alrededor de clases que no existen. El archivo es idempotente: se puede
> volver a ejecutar sin duplicar nada.

### 3 · Edge Functions

Carga primero los secretos del servidor, una sola vez:

```powershell
supabase secrets set GEMINI_API_KEY="..."
supabase secrets set TELEGRAM_BOT_TOKEN="..."
supabase secrets set TELEGRAM_WEBHOOK_SECRET="..."
```

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` ya están disponibles dentro de las
Edge Functions automáticamente — esas dos no hay que configurarlas.

```powershell
supabase functions deploy rachel-chat
supabase functions deploy rachel-plan
supabase functions deploy send-reminders
supabase functions deploy telegram-webhook --no-verify-jwt
```

`telegram-webhook` va sin verificación de JWT a propósito: Telegram no manda
uno, y la función está protegida por su propio `secret_token`.

### 4 · La app

Pon la URL y la `anon key` de tu proyecto en `Version movil/src/config.js`:

```powershell
cd "Version movil"
npm install
npx expo start
```

Escanea el QR con Expo Go, con el celular en el mismo WiFi que el PC. Si las dos
redes no se ven, `npx expo start --tunnel` funciona desde cualquier parte.

El detalle —permisos, por qué la voz va por Gemini y qué hace cada carpeta—
está en [Version movil/README.md](Version%20movil/README.md).

> Sin configurar, Rachel arranca en **modo local**: el orbe y la voz funcionan
> completos con un motor de reglas, pero sin datos ni IA. Sirve para ver la
> pantalla antes de tener credenciales.

### 5 · Telegram

Registra el webhook una sola vez y escríbele `/start` al bot: con eso Rachel
guarda tu `chat_id` sola y ya sabe a dónde escribirte. Luego programa los
recordatorios pegando `supabase/cron.sql` en el SQL Editor (lleva dos
marcadores que reemplazar).

Los dos pasos, con los comandos exactos, están en
[docs/SETUP.md](docs/SETUP.md) §7 y §8.

### 6 · El orquestador local (opcional)

Lo que atiende al celular por Tailscale y recibe las notificaciones del banco.
No hace falta para que Rachel funcione; el detalle está en
[docs/SETUP-LOCAL.md](docs/SETUP-LOCAL.md).

```powershell
cd backend
npm install
npm start
```

Arranca en `http://0.0.0.0:8791`. Desde el celular, **con el WiFi apagado**:

```
http://<tu-ip-de-tailscale>:8791/salud
```

La IP la da `tailscale ip -4` en el PC. Una vez responda, ponla en
`urlBackend` dentro de [Version movil/src/config.js](Version%20movil/src/config.js)
y la app dejará de hablar con la nube para hablar con tu portátil.

> Si lo dejas vacío, Rachel sigue funcionando contra las Edge Functions. Es la
> salida de emergencia si la VPN falla en mitad de una demostración.

---

## Cómo está armado

```
        ┌───────── tailnet privado · Tailscale (WireGuard) ─────────┐
        │                                                           │
  ┌─────┴─────┐                      ┌──────────────────────────┐   │
  │  Celular  │ ── datos móviles ──▶ │  backend/  ·  PC local   │   │
  │  Expo Go  │   100.x.y.z:8791     │  Node 24 + Express       │   │
  └─────┬─────┘                      └────────────┬─────────────┘   │
        │                                         │                 │
  ┌─────┴─────┐                                   │                 │
  │MacroDroid │ ──────────────────────────────────┤                 │
  └───────────┘                                   │                 │
        └─────────────────────────────────────────┼─────────────────┘
                                                  │
                          ┌───────────────────────▼──────────────────┐
                          │         Supabase (nube)                  │
                          │  PostgreSQL + RLS + pg_cron + Realtime   │
                          │  Edge Functions: rachel-chat ·           │
                          │  rachel-plan · telegram-webhook ·        │
                          │  send-reminders                          │
                          └───────────────────┬──────────────────────┘
                                              │
                              ┌───────────────┴───────────────┐
                              ▼                               ▼
                      Google Gemini API                 Telegram Bot API
```

El detalle está en [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md), con los
diagramas de secuencia y el esquema relacional. El reparto entre agentes, en
[docs/AGENTES.md](docs/AGENTES.md).

### El mismo código en dos runtimes

`supabase/functions/_shared/` lo ejecutan Deno (en Supabase) y Node 24 (en tu
PC), **sin una sola línea duplicada**. Node 24 corre TypeScript sin compilar y
acepta los imports con extensión `.ts` que Deno obliga a escribir; lo que falta
lo ponen un shim de `Deno.env` y un hook de resolución, los dos dentro de
`backend/src/compat/`.

Sin eso, el orquestador local habría exigido copiar las 1.400 líneas de
`tools.ts` y mantener dos versiones de las mismas reglas.

La app lee datos directo de Postgres para pintar rápido, pero **nunca** habla
con Gemini ni con Telegram: todo lo que necesita un secreto pasa por una Edge
Function.

### La decisión que define el proyecto

**Rachel entiende con IA, pero calcula con código.**

Gemini traduce lenguaje natural a filas de la base de datos y redacta las
respuestas. El que arma la agenda es
[`planner.ts`](supabase/functions/_shared/planner.ts): TypeScript puro,
determinista, sin red. Los modelos de lenguaje razonan mal con aritmética de
horarios —se les solapan bloques y se les pierden minutos— y cada
replanificación gastaría cuota. Además, así el planificador sigue funcionando
cuando la cuota se agota.

La misma separación aplica a las fechas:
[`events.ts`](supabase/functions/_shared/events.ts) calcula cuándo vuelve a
caer un cumpleaños o un pago mensual —y qué pasa con el 31 en febrero— sin
tocar la base ni el modelo, que es lo que permite probarlo con `node --test`.

### Tareas y fechas no son lo mismo

Una **tarea** consume horas y Rachel la reparte en bloques. Una **fecha** —un
cumpleaños, una cita, el arriendo— simplemente ocurre: avisa una semana antes,
el día anterior y esa misma mañana. Si además tiene hora, bloquea el hueco
igual que una clase, pero no gasta el tope diario de estudio: ir al odontólogo
no es estudiar.

### Estructura

```
.env.example    <- plantilla de credenciales; cópiala a .env.local
generar-secreto.ps1

Version movil/  LA APP · React Native sobre Expo Go
  src/config.js   <- TUS credenciales públicas van aquí
  src/orbe/       Orbe (Skia) · estados · fisica (worklets)
  src/voz/        grabadora (expo-audio) · habla (expo-speech)
  src/foto/       camara, para las facturas
  src/datos/      supabase · agenda · tareas · useDatos
  src/rachel/     cliente (con motor de reglas de respaldo)
  src/ui/         pantallas y componentes

supabase/       EL BACKEND
  migrations/     0001_schema · 0002_views · … · 0007_eventos · 0008_finanzas
  seed.sql        <- TUS horarios reales
  cron.sql        <- se pega a mano, lleva la service_role key
  functions/
    _shared/      planner · plan-service · events · event-service
                  agenda-visual · gemini · telegram · db · sanear
                  tools · tools-finanzas · agentes · extraccion
    rachel-chat · rachel-plan · telegram-webhook · send-reminders

backend/        EL ORQUESTADOR LOCAL (opcional) · Node 24 + Express
  src/compat/     el puente que deja correr _shared/ en Node
  src/rutas/      chat · banco
  verificar-*     comprobaciones que crean, prueban y limpian

docs/           SETUP · SETUP-LOCAL · ARQUITECTURA · AGENTES · DEMO
.github/        keepalive: mantiene despierto el proyecto gratuito de Supabase
```

## Comprobar que todo anda

```powershell
node --test supabase/functions/_shared/*_test.ts   # 51 pruebas, sin red
```

Esas no tocan la red ni la base: corren aunque todavía no hayas configurado nada.

Con el backend local levantado y `.env.local` relleno:

```powershell
cd backend
npm run spike    # ¿Node ejecuta el código compartido de Deno?
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-enrutador.ts
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-agente-finanzas.ts
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-ingesta.ts
```

Los que tocan la base crean sus datos con un prefijo reconocible y los borran
al terminar, también si algo falla a mitad.

Para probar la lectura de una factura sin montar el celular:

```powershell
node --import ./src/compat/arranque.ts --env-file=../.env.local probar-factura.ts C:\ruta\factura.jpg
```

---

## Notas

**Voz.** Expo Go no trae dictado nativo, así que la app graba y Gemini
transcribe en la misma petición que responde. Cuesta lo mismo que una petición
de texto y deja un solo consumidor del micrófono. El porqué largo está en
[Version movil/README.md](Version%20movil/README.md).

**Consola de desarrollo.** La app trae una consola oculta que fuerza cada estado
visual del orbe, útil para revisar las transiciones sin hablar.

**Seguridad.** Rachel corre en modo usuario único: RLS está activado pero las
políticas permiten al rol `anon`. Cualquiera con la URL del proyecto y la
`anon key` puede ver los datos. Fue una decisión consciente para el taller; el
paso a Supabase Auth está descrito al final de [docs/SETUP.md](docs/SETUP.md) y
toma unos 30 minutos.
