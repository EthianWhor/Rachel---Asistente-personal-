# SETUP — poner Rachel a funcionar desde cero

Esta es la única parte que no está en el código: crear las cuentas y sacar las
credenciales. Son **tres credenciales**, todas gratuitas, y toma unos 30 minutos.

Cuando tengas las tres, pégalas en `.env.local` — ese archivo está en
`.gitignore`, así que nunca se sube al repositorio.

> **Regla de oro:** ninguna de estas claves va dentro del código de la app. Las
> claves de Gemini y de Telegram viven **solo** en los secretos de Supabase, del
> lado del servidor. La única que llega al celular es la `anon key` de Supabase,
> que está diseñada para ser pública.

---

## 1 · Supabase (base de datos + backend)

**Costo:** gratis para siempre. 500 MB de base de datos, 500 000 invocaciones de
Edge Functions al mes, 2 proyectos activos. No pide tarjeta.

1. Entra a <https://supabase.com> → **Start your project** → inicia sesión con GitHub.
2. **New project**:
   - Name: `rachel`
   - Database Password: genera una y **guárdala** (la vas a necesitar si usas el CLI).
   - Region: `East US (North Virginia)` — la más cercana a Colombia con menor latencia.
   - Plan: **Free**
3. Espera ~2 minutos a que aprovisione.
4. Ve a **Project Settings → API** y copia:
   - **Project URL** → `SUPABASE_URL`
   - **anon / public key** → `SUPABASE_ANON_KEY`
   - **service_role key** → `SUPABASE_SERVICE_ROLE_KEY` ⚠️ *esta última es la
     llave maestra: salta todas las políticas de seguridad. Nunca la pongas en el
     frontend ni la subas a git.*

### Desplegar las Edge Functions: dos caminos

Si no tienes Node ni Python instalados, cualquiera de los dos caminos sirve:

**Camino A · Sin instalar nada (recomendado para el taller)**

El dashboard de Supabase trae un editor de Edge Functions. Entra a
**Edge Functions → Deploy a new function → Via Editor**, crea una función con
cada uno de estos nombres y pega el contenido del archivo correspondiente:

| Nombre de la función | Archivo |
|---|---|
| `rachel-chat` | `supabase/functions/rachel-chat/index.ts` |
| `rachel-plan` | `supabase/functions/rachel-plan/index.ts` |
| `telegram-webhook` | `supabase/functions/telegram-webhook/index.ts` |
| `send-reminders` | `supabase/functions/send-reminders/index.ts` |

Ojo: los archivos de `_shared/` también hay que subirlos. En el editor, crea
dentro de cada función los archivos que importa (`../_shared/db.ts`, etc.) — o
más simple: sube `_shared` como una función más y ajusta las rutas. Si esto se
vuelve engorroso, usa el camino B.

Las migraciones (`0001`, `0002`), el `seed.sql` y el `cron.sql` se pegan
directamente en **SQL Editor** sin necesidad de CLI.

**Camino B · Instalar el CLI (más cómodo si vas a iterar)**

El CLI de Supabase es un único ejecutable, no necesita Node:

1. Descarga `supabase_windows_amd64.zip` de
   <https://github.com/supabase/cli/releases/latest>
2. Descomprímelo en, por ejemplo, `C:SERSTU_USUARIOBIN`
3. Añade esa carpeta al PATH:

```powershell
$bin = "C:SERSTU_USUARIOBIN"
[Environment]::SetEnvironmentVariable(
  "Path",
  [Environment]::GetEnvironmentVariable("Path", "User") + ";$bin",
  "User")
# Cierra y vuelve a abrir la terminal
supabase --version
```

Luego, desde la carpeta del proyecto:

```powershell
supabase login
supabase link --project-ref TU_PROJECT_REF   # el ref sale en la URL del dashboard
supabase db push
```

---

## 2 · Google Gemini (el cerebro conversacional)

**Costo:** gratis. El nivel gratuito de Gemini Flash permite del orden de 15
peticiones por minuto y ~1500 al día. No pide tarjeta de crédito.

1. Entra a <https://aistudio.google.com/app/apikey> con tu cuenta de Google.
2. **Create API key** → elige o crea un proyecto de Google Cloud.
3. Copia la clave → `GEMINI_API_KEY`.

**Verifica que funciona** (PowerShell, reemplaza `TU_CLAVE`):

```powershell
$key = "TU_CLAVE"
$body = '{"contents":[{"parts":[{"text":"Responde solo: OK"}]}]}'
Invoke-RestMethod -Method Post -ContentType "application/json" -Body $body `
  -Uri "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=$key"
```

Si responde con un texto, la clave sirve. Si da 400/403, revísala.

> Si el modelo `gemini-flash-latest` no existiera en tu proyecto, consulta
> <https://ai.google.dev/gemini-api/docs/models> y usa el ID del modelo Flash
> vigente. El nombre del modelo está en un solo lugar del código
> (`supabase/functions/_shared/gemini.ts`), así que cambiarlo es una línea.

---

## 3 · Telegram (los recordatorios)

**Costo:** gratis, sin límites prácticos, sin verificación de negocio.

1. En Telegram, busca **@BotFather** y escríbele `/newbot`.
2. Nombre visible: `Rachel`
3. Username: algo terminado en `bot` y que esté libre, p. ej. `rachel_TUNOMBRE_bot`.
4. BotFather te devuelve un token tipo `7123456789:AAH...` → `TELEGRAM_BOT_TOKEN`.
5. Opcional, para que se vea bien: `/setdescription`, `/setuserpic`.

**Inventa además un secreto de webhook** — cualquier cadena aleatoria larga. Sirve
para que solo Telegram pueda invocar nuestra Edge Function:

```powershell
# Genera uno
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object {[char]$_})
```

Guárdalo como `TELEGRAM_WEBHOOK_SECRET`.

> No necesitas buscar tu `chat_id` a mano. Cuando el bot esté desplegado, le
> escribes `/start` y Rachel lo guarda sola en la tabla `settings`.

---

## 4 · Rellenar `.env.local`

Copia `.env.example` a `.env.local` y pega los valores:

```powershell
Copy-Item .env.example .env.local
notepad .env.local
```

---

## 5 · Cargar los secretos en Supabase

Los tres secretos del servidor se suben una sola vez (no van en el repo):

```powershell
supabase secrets set GEMINI_API_KEY="..."
supabase secrets set TELEGRAM_BOT_TOKEN="..."
supabase secrets set TELEGRAM_WEBHOOK_SECRET="..."
```

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` ya están disponibles dentro de las
Edge Functions automáticamente — no hay que configurarlas.

---

## 6 · Desplegar el backend

```powershell
supabase functions deploy rachel-chat
supabase functions deploy rachel-plan
supabase functions deploy telegram-webhook
supabase functions deploy send-reminders
```

Comprueba que `rachel-chat` responde:

```powershell
$url = "https://TU_PROJECT_REF.supabase.co/functions/v1/rachel-chat"
$anon = "TU_ANON_KEY"
Invoke-RestMethod -Method Post -Uri $url `
  -Headers @{ Authorization = "Bearer $anon"; apikey = $anon } `
  -ContentType "application/json" `
  -Body '{"mensaje":"hola"}'
```

Debe devolver un objeto con un campo `texto`.

---

## 7 · Conectar el bot de Telegram

Registra el webhook **una sola vez**. Reemplaza los tres valores:

```powershell
$token   = "TU_TELEGRAM_BOT_TOKEN"
$ref     = "TU_PROJECT_REF"
$secreto = "TU_TELEGRAM_WEBHOOK_SECRET"

Invoke-RestMethod -Method Post `
  -Uri "https://api.telegram.org/bot$token/setWebhook" `
  -Body @{
    url          = "https://$ref.supabase.co/functions/v1/telegram-webhook"
    secret_token = $secreto
  }
```

Debe responder `ok: True`. Comprueba el estado en cualquier momento con:

```powershell
Invoke-RestMethod "https://api.telegram.org/bot$token/getWebhookInfo"
```

Si `last_error_message` trae algo, ahí está la pista.

> El webhook apunta a una función con `verify_jwt` activo por defecto, y
> Telegram no manda un JWT. Despliégala sin esa verificación —está protegida
> por su propio `secret_token`:
>
> ```powershell
> supabase functions deploy telegram-webhook --no-verify-jwt
> ```

Por último, escríbele **`/start`** al bot desde tu Telegram. Con eso Rachel
guarda tu `chat_id` en la tabla `settings` y ya sabe a dónde escribirte.

---

## 8 · Programar los recordatorios

Abre `supabase/cron.sql`, reemplaza los dos marcadores
(`PEGA_AQUI_TU_SERVICE_ROLE_KEY` y `TU_PROJECT_REF`) y pega el resultado en el
**SQL Editor** del dashboard. No lo guardes con la clave dentro.

Verifica:

```sql
select jobid, jobname, schedule, active from cron.job;
```

Y fuerza un envío de prueba sin esperar 15 minutos:

```sql
update reminders set enviar_en = now(), estado = 'pendiente'
where estado = 'pendiente' limit 1;
```

---

## 9 · Keepalive (opcional pero recomendado)

Supabase pausa los proyectos gratuitos tras 7 días de inactividad. El workflow
`.github/workflows/keepalive.yml` lo evita con una consulta diaria.

En GitHub → Settings → Secrets and variables → Actions, añade:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`

---

## Checklist

- [ ] Proyecto de Supabase creado y `Project URL` + `anon key` copiadas
- [ ] CLI de Supabase instalado y enlazado (`supabase link`)
- [ ] `GEMINI_API_KEY` obtenida y verificada con el `curl` de prueba
- [ ] Bot de Telegram creado y token guardado
- [ ] `TELEGRAM_WEBHOOK_SECRET` generado
- [ ] `.env.local` completo
- [ ] Secretos cargados con `supabase secrets set`
- [ ] `Version movil/src/config.js` relleno con la URL y la anon key
- [ ] Migraciones aplicadas (`0001`, `0002`) y `seed.sql` con tus horarios reales
- [ ] Las cuatro Edge Functions desplegadas
- [ ] Webhook de Telegram registrado y `/start` enviado al bot
- [ ] `supabase/cron.sql` ejecutado en el SQL Editor
- [ ] Secretos del repositorio añadidos para el keepalive

---

## Nota de seguridad — leer una vez

Rachel viene configurada en **modo usuario único**: no hay pantalla de login. Las
políticas de seguridad a nivel de fila (RLS) están **activadas** en todas las
tablas, pero permiten al rol `anon` leer y escribir. En la práctica esto significa
que **cualquiera con la URL del proyecto y la `anon key` puede ver los datos**.
La `anon key` viaja dentro de la app, así que hay que darla por conocida.

Para un taller de clase es un riesgo aceptable y fue una decisión consciente. Si
lo quieres cerrar (o si el profesor pregunta por seguridad), la migración a
Supabase Auth con un solo usuario toma unos 30 minutos: se activa
email/password en el dashboard, se añade una columna `owner_id` a cada tabla y
las políticas pasan de `using (true)` a `using (auth.uid() = owner_id)`.
