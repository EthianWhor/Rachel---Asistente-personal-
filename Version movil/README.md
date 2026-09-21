# Rachel Móvil

La app nativa, en React Native. Corre dentro de **Expo Go**: no hay que compilar
nada, ni instalar Android Studio, ni firmar un APK.

Habla con Supabase (Postgres y las Edge Functions) y comparte el bot de Telegram
con los recordatorios. Todo lo que necesita un secreto pasa por el servidor: la
app solo lleva la `anon key`, que es pública por diseño.

---

## Levantarlo

```powershell
cd "Version movil"
npm install
npx expo start
```

Después, en el celular:

1. Instala **Expo Go** desde Play Store / App Store.
2. Conecta el celular al **mismo WiFi** que el PC.
3. Escanea el QR de la terminal, o abre Expo Go → *Enter URL manually* y
   escribe la dirección `exp://…:8081` que sale en pantalla.

Si el celular y el PC no pueden verse (redes distintas, WiFi con aislamiento
de clientes, VPN):

```powershell
npx expo start --tunnel
```

Va más lento pero funciona desde cualquier red.

> Antes de arrancar, rellena `src/config.js` con la URL y la `anon key` de tu
> proyecto de Supabase. Sin eso la app abre en modo local: el orbe y la voz
> funcionan, pero no hay datos ni IA.

---

## Por qué la voz funciona así

Expo Go trae un conjunto **fijo** de módulos nativos. Todo lo que Rachel
necesita está dentro… menos uno:

| Necesidad | Módulo | ¿En Expo Go? |
|---|---|---|
| El orbe, con glow y 5 capas a 60fps | `@shopify/react-native-skia` | ✅ |
| Animación en hilo aparte | `react-native-reanimated` | ✅ |
| Grabar voz con nivel de audio | `expo-audio` | ✅ |
| Que Rachel hable | `expo-speech` | ✅ |
| Leer facturas con la cámara | `expo-image-picker` | ✅ |
| **Dictado / voz a texto nativo** | — | ❌ **no existe** |

El dictado nativo obliga a compilar un *development build*, que es justo lo que
este proyecto quería evitar.

**La solución:** Gemini ya acepta audio como entrada. La app graba, manda el
archivo a `rachel-chat`, y el servidor transcribe y responde en la misma
petición. Cuesta lo mismo que una petición de texto, o sea $0.

Y tiene una ventaja que no era el objetivo: **un solo consumidor del
micrófono**. Cuando el nivel de audio que mueve la onda y el motor que
transcribe son dos cosas distintas peleándose por el mismo micrófono, en
Android la onda se mueve y no se transcribe nada. Aquí eso no puede pasar:
grabar es lo único que toca el micrófono, y la transcripción ocurre después,
en el servidor.

### Lo que se pierde, dicho claro

- **No hay palabra clave.** Escuchar siempre significaría subir audio sin
  parar: se comería la cuota y la batería. Aquí es tocar para hablar.
- **~1 s más de espera** por la transcripción. Medido de punta a punta: 3,4 s
  desde que dejas de hablar hasta que Rachel contesta.
- **La onda es amplitud, no espectro.** `expo-audio` entrega un número (dBFS),
  no un espectro de frecuencias. La forma se reconstruye con armónicos
  procedurales pesados hacia los graves: se ve como una onda de voz, pero por
  dentro es un solo número suavizado, no 128 bandas.

---

## Estructura

```
src/
├── config.js              ← TUS claves públicas y los ajustes de grabación
├── tema.js                paleta, tipografía y helpers de color
├── App.jsx                pestañas, datos compartidos
├── orbe/
│   ├── Orbe.jsx           las 5 capas, en Skia
│   ├── estados.js         los 5 estados y sus 9 parámetros
│   └── fisica.js          worklets: suavizado, ruido, forma de la onda
├── voz/
│   ├── grabadora.js       expo-audio + corte por silencio
│   └── habla.js           expo-speech
├── foto/camara.js         expo-image-picker, para las facturas
├── datos/
│   ├── supabase.js        cliente (sin sesión: anon key + RLS abierta)
│   ├── agenda.js          lectura de las vistas
│   ├── tareas.js          las dos escrituras directas
│   └── useDatos.js        estado compartido + realtime + refresco
├── rachel/cliente.js      Edge Functions + motor de reglas local
└── ui/                    pantallas y componentes
```

### El orbe

Cinco capas dibujadas con Skia sobre un `Canvas`, animadas desde el hilo de UI
con `useFrameCallback` para que no dependan del hilo de JavaScript:

- El estado visual vive en **shared values numéricos** de Reanimated, no en
  objetos: los worklets de `fisica.js` corren en el hilo de UI y ahí no se
  puede tocar el heap de JS.
- Las trayectorias se derivan con `useDerivedValue` a un `SkPath`, que Skia
  redibuja sin volver a pasar por React.
- El glow es doble trazado con `blendMode="plus"`: el mismo camino pintado dos
  veces, uno ancho y difuso debajo del nítido.

Las constantes están fijadas a propósito —radio `min(w,h)*0.21`, 3 anillos, 96
partículas, semilla `20260908`—, así que el orbe se ve idéntico en cada
arranque y en cada dispositivo.

---

## Requisitos del backend

La app necesita todas las migraciones de `supabase/migrations/`, y una en
concreto sin la cual pierde la memoria:

```
supabase/migrations/0006_origen_movil.sql
```

Amplía el `check` de `conversations.origen` para admitir `'movil'`. Sin ella la
app responde igual, pero Rachel no guarda memoria de lo que se le dice desde el
celular.

---

## Qué NO hace, y por qué

- **Notificaciones push.** Expo Go dejó de soportarlas en el SDK 53. No hace
  falta: los recordatorios llegan por Telegram, que funciona con la app cerrada.
- **Modo offline.** Necesita red para Gemini y Supabase. Sin ella queda el
  motor de reglas local, que responde por la agenda ya cargada.
- **Login.** Es de usuario único, con RLS activada pero abierta al rol `anon`.
  La nota de seguridad al final de [docs/SETUP.md](../docs/SETUP.md) explica
  cómo cerrarlo.
