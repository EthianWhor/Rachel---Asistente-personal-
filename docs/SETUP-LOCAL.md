# Montar el servidor local

Lo que hay que hacer a mano para que Rachel corra en tu PC y el celular la
alcance desde la calle. Unos 45 minutos, todo gratis.

[SETUP.md](SETUP.md) sigue siendo la guía de las tres cuentas originales
(Supabase, Gemini, Telegram). Esto se suma, no lo reemplaza.

---

## 1 · Tailscale (~15 min)

La red privada entre tu celular y tu portátil. Plan personal: gratis hasta 100
dispositivos.

### En el PC

1. Descarga de <https://tailscale.com/download/windows> e instala.
2. Inicia sesión (Google o GitHub sirven).
3. Apunta tu IP:

```powershell
tailscale ip -4
```

Sale algo como `100.101.102.103`. Esa es la dirección que el celular usará.

### En el celular

1. Instala **Tailscale** desde Play Store.
2. Inicia sesión **con la misma cuenta**.
3. Activa la VPN. Debe aparecer tu PC en la lista.

### La prueba que importa

```powershell
cd backend
npm start
```

Ahora, en el celular, **apaga el WiFi** y deja solo datos móviles. Abre el
navegador en:

```
http://100.101.102.103:8791/salud
```

Si sale `{"ok":true,...}`, ya está el 15% de la rúbrica. Si no sale, mira
"Cuando no conecta" más abajo.

### Conectar la app

En [Version movil/src/config.js](../Version%20movil/src/config.js):

```js
urlBackend: 'http://100.101.102.103:8791',
```

Déjalo vacío para volver a la nube. Es la salida de emergencia si la VPN falla
durante la demostración.

> **Nunca uses Tailscale Funnel.** Da una URL pública y es cómodo, pero la
> rúbrica dice *"sin túneles inseguros o puertos expuestos"*. Funnel es
> exactamente un puerto expuesto: te costaría el criterio que intenta cumplir.

### Cuando no conecta

| Síntoma | Qué mirar |
|---|---|
| El navegador del celular no carga nada | ¿Está la VPN activa? El icono de llave en la barra de estado |
| `tailscale status` no ve el celular | Los dos dispositivos deben estar en la misma cuenta |
| Conecta en WiFi pero no en datos | Desactiva el ahorro de batería para Tailscale |
| Responde `/salud` pero la app no | ¿`urlBackend` lleva `http://` y el puerto? |
| El PC no responde a nada | El firewall de Windows. Permite Node en redes privadas |

Si Android bloquea el HTTP sin cifrar, hay salida sin exponer nada:

```powershell
tailscale serve --bg 8791
```

Eso da HTTPS **dentro** del tailnet, con certificado válido. No es Funnel: sigue
sin ser accesible desde internet.

---

## 2 · MacroDroid — la ingesta bancaria (~15 min)

Lo que hace que un pago quede registrado sin que toques el teléfono.

1. Instala **MacroDroid** desde Play Store (gratis, 5 macros; hace falta una).
2. Crea una macro nueva.

**Disparador:** *Notificaciones → Notificación recibida*
- Aplicación: la de tu banco (Bancolombia, Nequi, Daviplata…)
- Deja el filtro de texto vacío: el backend decide qué es una compra y qué no.

**Acción:** *Conectividad → Petición HTTP*
- Método: `POST`
- URL: `http://100.101.102.103:8791/webhook/banco`
- Content-Type: `application/json`
- Cabecera: `X-Rachel-Secreto` con el valor de `RACHEL_WEBHOOK_SECRETO` de tu
  `.env.local`
- Cuerpo:

```json
{"texto":"[notification_text]","app":"[app_name]"}
```

Los corchetes son variables de MacroDroid: las insertas con el botón de la
lupa, no las escribas a mano.

3. Dale a MacroDroid el permiso especial de **acceso a notificaciones** cuando
   lo pida. Sin eso el disparador no se activa nunca.

### Macro de respaldo para el video

Los bancos no notifican cuando uno quiere. Crea una segunda macro con
disparador **widget** o **sacudir el teléfono**, y la misma acción HTTP pero con
un texto fijo:

```json
{"texto":"Bancolombia: Compra por $54.900 en ARA CALLE 80 con tu Tarjeta de Credito *1234","app":"Bancolombia"}
```

El taller acepta explícitamente *"simular o ejecutar en vivo"*.

### Comprobar sin el celular

```powershell
cd backend
npm start
# en otra terminal
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-ingesta.ts
```

Prueba las cinco cosas que importan: el secreto, la compra, el duplicado, y que
un aviso de saldo o un código de verificación **no** se registren como gastos.

---

## 3 · Gmail por IMAP (~15 min)

Para el agente de secretaría. Se usa contraseña de aplicación y no OAuth: son
16 caracteres contra un proyecto de Google Cloud con pantalla de consentimiento.
El taller admite IMAP explícitamente.

1. Activa la **verificación en dos pasos** en
   <https://myaccount.google.com/security>. Sin esto no existen las contraseñas
   de aplicación.
2. Entra en <https://myaccount.google.com/apppasswords>.
3. Crea una para "Rachel". Salen 16 letras en cuatro grupos.
4. A `.env.local`, **sin los espacios**:

```
GMAIL_USUARIO=tucorreo@gmail.com
GMAIL_APP_PASSWORD=abcdefghijklmnop
```

### Si no aparece la opción de contraseñas de aplicación

- La verificación en dos pasos no está activa de verdad. Compruébalo.
- Es una cuenta de la universidad y el administrador lo bloqueó. Entonces toca
  Gmail API con OAuth, o usar una cuenta personal para la demostración.

---

## Checklist

- [ ] `tailscale ip -4` da una IP `100.x` en el PC
- [ ] El celular ve el PC en la app de Tailscale
- [ ] `/salud` responde desde el celular **con el WiFi apagado**
- [ ] `urlBackend` puesta en `config.js`
- [ ] `RACHEL_WEBHOOK_SECRETO` en `.env.local`
- [ ] Macro de MacroDroid creada y con permiso de notificaciones
- [ ] `verificar-ingesta.ts` en verde
- [ ] Contraseña de aplicación de Gmail en `.env.local`
