# SETUP — poner Rachel a funcionar desde cero

Esta es la única parte que no está en el código: crear las cuentas y sacar las
credenciales. Todo es gratis y ninguna cuenta pide tarjeta.

Las credenciales van en `.env.local`, que está en `.gitignore` y nunca se sube.
Las que necesita el servidor se copian además a los secretos de Supabase.

> **Regla de oro:** ninguna clave va dentro del código ni del repositorio.

> **Sin `supabase login`.** El CLI de Supabase se usa con un token que vive
> solo en `.env.local` (`SUPABASE_ACCESS_TOKEN`). Así no se mezcla con otras
> cuentas de Supabase que haya en el mismo PC, y no hace falta la contraseña de
> la base: las migraciones van por la API de administración.

Antes de empezar: Node 22 o más nuevo (`node --version`).

---

## 1 · Supabase (base de datos + backend)

**Costo:** gratis. 500 MB de base, 500 000 invocaciones al mes, 2 proyectos.

1. En <https://supabase.com> crea un proyecto (región `East US`, plan Free).
2. **Project Settings → API**, copia a `.env.local`:
   - **Project URL** → `SUPABASE_URL`
   - El ref (lo que va antes de `.supabase.co`) → `SUPABASE_PROJECT_REF`
   - **anon key** → `SUPABASE_ANON_KEY`
   - **service_role key** → `SUPABASE_SERVICE_ROLE_KEY` ⚠️ la llave maestra.
3. En <https://supabase.com/dashboard/account/tokens>, con la cuenta de Rachel,
   crea un token → `SUPABASE_ACCESS_TOKEN`.

```powershell
Copy-Item .env.example .env.local
notepad .env.local
```

### Aplicar las migraciones

```powershell
node --env-file=.env.local scripts/supabase-sql.mjs (Get-ChildItem supabase/migrations/*.sql | Sort-Object Name | ForEach-Object FullName)
```

Cada archivo va en orden y el script se detiene en el primero que falle. Para
una consulta suelta:

```powershell
node --env-file=.env.local scripts/supabase-sql.mjs -e "select * from settings"
```

`supabase/seed.sql` trae los ajustes personales (`settings`) y los contextos
(universidad, trabajos). Su parte de horarios (`fixed_blocks`) ya no se lee:
las clases salen de Google Calendar.

---

## 2 · Google Gemini (el cerebro conversacional)

1. En <https://aistudio.google.com/app/apikey> → **Create API key**.
2. Cópiala a `GEMINI_API_KEY`.

El modelo está en un solo lugar (`supabase/functions/_shared/gemini.ts`).

---

## 3 · Telegram

1. En Telegram, **@BotFather** → `/newbot`. El token → `TELEGRAM_BOT_TOKEN`.
2. Genera un secreto de webhook con `.\generar-secreto.ps1` →
   `TELEGRAM_WEBHOOK_SECRET`.

No hace falta buscar el `chat_id`: al escribirle `/start` al bot, Rachel lo
guarda sola.

---

## 4 · Google Calendar

Rachel escribe en tu Google Calendar **con tu cuenta**, así los avisos de lo
que crea suenan en tu celular como los de cualquier evento tuyo. Por eso usa
OAuth con tu usuario y no una cuenta de servicio.

### 4.1 · Proyecto y API

1. <https://console.cloud.google.com> → crea un proyecto (`rachel`).
2. **APIs y servicios → Biblioteca** → **Google Calendar API** → Habilitar.

### 4.2 · Pantalla de consentimiento, **publicada**

1. **APIs y servicios → Pantalla de consentimiento de OAuth** (Google Auth
   Platform). Tipo: **Externo**. Nombre: `Rachel`. Tu correo como soporte y
   contacto.
2. En **Acceso a los datos**, agrega los permisos:
   - `https://www.googleapis.com/auth/calendar.events`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
3. En **Público**, pulsa **Publicar app** → En producción.

> **Por qué publicada:** en modo «Prueba», Google invalida el permiso a los 7
> días y Rachel dejaría de ver tu calendario cada semana. Publicada, no caduca.
> Google no la revisa mientras la use solo su dueño; al autorizar saldrá un
> aviso de «app no verificada»: **Avanzado → Ir a Rachel**.

> **Si «Publicar app» está desactivado:** en **Información de la marca** llena
> la página principal y la política de privacidad (sirve el enlace del
> repositorio en GitHub) y agrega `github.com` en **Dominios autorizados**.
> Guarda y el botón se habilita.

### 4.3 · Cliente OAuth

1. **Clientes → Crear cliente** → tipo **App de escritorio**.
2. Copia el ID → `GOOGLE_CLIENT_ID` y el secreto → `GOOGLE_CLIENT_SECRET`.

### 4.4 · Autorizar (una vez)

```powershell
node --env-file=.env.local scripts/google-autorizar.mjs
```

Abre el navegador, aceptas con tu cuenta, y el script guarda
`GOOGLE_REFRESH_TOKEN` en `.env.local` sin mostrarlo en pantalla.

Si algún día Rachel avisa por Telegram que perdió el acceso, se repite este
paso y se vuelve a cargar el secreto (§5).

---

## 5 · Cargar los secretos en Supabase

Primero, en PowerShell, carga `.env.local` en la sesión:

```powershell
Get-Content .env.local | Where-Object { $_ -match '^\s*([A-Z_]+)=(.+)$' } | ForEach-Object { Set-Item "env:$($Matches[1])" $Matches[2] }
```

Y sube **solo** los secretos del servidor:

```powershell
npx supabase@latest secrets set --remote=$env:SUPABASE_PROJECT_REF "GEMINI_API_KEY=$env:GEMINI_API_KEY" "TELEGRAM_BOT_TOKEN=$env:TELEGRAM_BOT_TOKEN" "TELEGRAM_WEBHOOK_SECRET=$env:TELEGRAM_WEBHOOK_SECRET" "GOOGLE_CLIENT_ID=$env:GOOGLE_CLIENT_ID" "GOOGLE_CLIENT_SECRET=$env:GOOGLE_CLIENT_SECRET" "GOOGLE_REFRESH_TOKEN=$env:GOOGLE_REFRESH_TOKEN"
```

> No uses `secrets set --env-file .env.local`: subiría también el token del
> CLI a las Edge Functions.

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` ya están dentro de las Edge
Functions; no se cargan.

---

## 6 · Desplegar el backend

Con `.env.local` cargado en la sesión (§5):

```powershell
foreach ($f in 'rachel-chat','rachel-plan','send-reminders','gcal-sync','telegram-webhook') { npx supabase@latest functions deploy $f --remote=$env:SUPABASE_PROJECT_REF --use-api }
```

`telegram-webhook` va sin JWT (lo dice `supabase/config.toml`): Telegram no
manda uno, y la función está protegida por su `secret_token`.

Comprueba la sincronización del calendario:

```powershell
Invoke-RestMethod -Method Post -Uri "$env:SUPABASE_URL/functions/v1/gcal-sync" -Headers @{ Authorization = "Bearer $env:SUPABASE_SERVICE_ROLE_KEY" }
```

Debe responder algo como `calendarios: 2, filas: 120, fallidos: {}`.

---

## 7 · Conectar el bot de Telegram

```powershell
Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$env:TELEGRAM_BOT_TOKEN/setWebhook" -Body @{ url = "$env:SUPABASE_URL/functions/v1/telegram-webhook"; secret_token = $env:TELEGRAM_WEBHOOK_SECRET }
```

Debe responder `ok: True`. Si algo falla, `getWebhookInfo` trae la pista en
`last_error_message`. Luego escríbele **`/start`** al bot.

---

## 8 · Programar los trabajos

`supabase/cron.sql` activa `pg_cron` y `pg_net`, guarda la service_role key en
Vault y programa dos trabajos cada 15 minutos:

| Trabajo | Qué hace |
|---|---|
| `rachel-recordatorios` | `send-reminders`: resumen de la mañana y avisos de bloques y entregas |
| `rachel-gcal` | `gcal-sync`: vuelve a leer tu Google Calendar |

Reemplaza los marcadores (`PEGA_AQUI_TU_SERVICE_ROLE_KEY`, `TU_PROJECT_REF`) en
una copia y pégala en el **SQL Editor**. No guardes el archivo con la clave.

```sql
select jobname, schedule, active from cron.job;
select status_code, created from net._http_response order by created desc limit 5;
```

---

## 9 · Keepalive

Supabase pausa los proyectos gratis tras 7 días sin actividad. El workflow
`.github/workflows/keepalive.yml` lo evita llamando una vez al día a
`rachel_hoy()`, lo único que la `anon key` puede tocar.

En GitHub → Settings → Secrets and variables → Actions: `SUPABASE_URL` y
`SUPABASE_ANON_KEY`.

---

## Checklist

- [ ] Proyecto de Supabase y `.env.local` con URL, ref, anon, service_role y token
- [ ] Migraciones aplicadas con `scripts/supabase-sql.mjs`
- [ ] `GEMINI_API_KEY`
- [ ] Bot de Telegram y `TELEGRAM_WEBHOOK_SECRET`
- [ ] Google: API habilitada, consentimiento **publicado**, cliente de escritorio
- [ ] `scripts/google-autorizar.mjs` corrido
- [ ] Secretos cargados (§5) y funciones desplegadas (§6)
- [ ] Webhook registrado y `/start` enviado
- [ ] `cron.sql` ejecutado: `rachel-recordatorios` y `rachel-gcal`
- [ ] Secretos del keepalive en GitHub

---

## Nota de seguridad

- **La base está cerrada para `anon`.** Desde la migración `0010`, la `anon key`
  no puede leer ni escribir ninguna tabla; solo llamar `rachel_hoy()` para el
  keepalive. Todo lo demás pasa por las Edge Functions con la service_role.
- **El refresh token de Google es una llave a tu calendario.** Vive solo en
  `.env.local` y en los secretos de Supabase. Si se filtra, revócalo en
  <https://myaccount.google.com/permissions> y vuelve a autorizar (§4.4).
- **Si una clave se pega en un chat o una captura**, rótala: Supabase (API →
  Reset), Google Cloud (Clientes → restablecer secreto), BotFather (`/revoke`).
