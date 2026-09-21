# Arquitectura

Documento técnico de Rachel: cómo está repartido el sistema, qué recorre una
petición de principio a fin, y cómo está modelada la base de datos.

---

## 1 · Topología

Rachel corre en dos sitios a la vez, y la división no es estética: cada pieza
está donde puede estar.

```
        ┌───────── tailnet privado · Tailscale (WireGuard) ─────────┐
        │                                                           │
  ┌─────┴─────┐                      ┌──────────────────────────┐   │
  │  Celular  │ ── datos móviles ──▶ │  backend/  ·  PC local   │   │
  │  Expo Go  │   100.x.y.z:8791     │  Node 24 + Express       │   │
  └─────┬─────┘                      │                          │   │
        │                            │  POST /chat              │   │
  ┌─────┴─────┐                      │  POST /webhook/banco     │   │
  │MacroDroid │ ───────────────────▶ │  GET  /salud             │   │
  └───────────┘                      └────────────┬─────────────┘   │
                                                  │                 │
        └─────────────────────────────────────────┼─────────────────┘
                                                  │
                          ┌───────────────────────▼──────────────────┐
                          │         Supabase (nube)                  │
                          │  PostgreSQL + RLS + pg_cron + Realtime   │
                          │                                          │
                          │  Edge Functions (Deno):                  │
                          │    rachel-chat · rachel-plan             │
                          │    telegram-webhook · send-reminders     │
                          └───────────────────┬──────────────────────┘
                                              │
                              ┌───────────────┴───────────────┐
                              ▼                               ▼
                      Google Gemini API                 Telegram Bot API
```

### Qué vive dónde, y por qué

| Pieza | Dónde | Motivo |
|---|---|---|
| Orquestador y agentes | Los dos | El código es el mismo archivo; ver §2 |
| Webhook del banco | Solo PC | El taller exige que la automatización del móvil llegue al servidor propio por IP privada |
| Agente de correo | Solo PC | IMAP necesita TCP crudo, que las Edge Functions no permiten |
| Recordatorios y Telegram | Solo nube | Tienen que funcionar con el portátil apagado |
| Base de datos | Solo nube | Único punto de verdad para los dos runtimes |

### Un solo código fuente, dos runtimes

`supabase/functions/_shared/` lo ejecutan **Deno** (en Supabase) y **Node 24**
(en el PC), sin duplicar una línea. Tres piezas lo hacen posible:

1. Los imports usan `npm:@supabase/supabase-js@2`, que Deno resuelve de forma
   nativa, y que en Node resuelve un hook de resolución
   ([backend/src/compat/resolver.mjs](../backend/src/compat/resolver.mjs)).
2. Node 24 ejecuta TypeScript sin compilar y acepta imports con extensión
   `.ts`, que es como Deno obliga a escribirlos.
3. Un shim de tres líneas da un `Deno.env` que responde como el de verdad
   ([backend/src/compat/deno.ts](../backend/src/compat/deno.ts)).

La alternativa era copiar `tools.ts` —1.400 líneas— y mantener dos versiones de
las mismas reglas de idempotencia y saneamiento. Se habrían separado en
silencio, y el síntoma habría aparecido como *"por Telegram me contesta otra
cosa"*.

---

## 2 · Diagrama de secuencia · comando por voz

El caso completo: Ethian toca el orbe, dice una frase que mezcla dinero y
tiempo, y Rachel le responde cruzando los dos dominios.

```mermaid
sequenceDiagram
    autonumber
    actor E as Ethian
    participant A as App (Expo Go)
    participant T as Tailscale
    participant B as backend/ (PC)
    participant G as Gemini
    participant D as PostgreSQL

    E->>A: toca el orbe y habla
    Note over A: expo-audio graba m4a 16 kHz<br/>y corta al detectar silencio
    A->>T: POST /chat { audio: base64 }
    T->>B: 100.x.y.z:8791 (WireGuard)

    B->>G: transcribir(audio)
    G-->>B: "¿cuánto gasté y me alcanza el tiempo?"

    rect rgb(240, 240, 250)
        Note over B,G: Enrutamiento
        B->>G: extraer(frase, esquema de ruta)
        G-->>B: { agentes: [finanzas, planeacion] }
    end

    Note over B: componer() concatena<br/>los dos juegos de herramientas<br/>y las dos secciones del prompt

    loop hasta 4 rondas
        B->>G: conversar(sistema, herramientas)
        G-->>B: functionCall
        B->>D: SELECT / INSERT
        D-->>B: filas
        B->>G: functionResponse
    end

    G-->>B: respuesta redactada
    B->>D: guardar turno
    B-->>T: { texto, enrutamiento, acciones }
    T-->>A: respuesta
    A->>A: expo-speech lee en voz alta
    A-->>E: voz + transcripción + "→ finanzas + planeacion"
```

**Decisión visible en el diagrama:** la transcripción y el enrutamiento son
llamadas aparte, antes del bucle. Meterlas dentro costaría reenviar el audio en
cada ronda y perdería la transcripción cuando el modelo llama a una herramienta
sin escribir texto.

---

## 3 · Diagrama de secuencia · ingesta sin fricción

Ethian paga algo en la calle. No toca el teléfono.

```mermaid
sequenceDiagram
    autonumber
    participant Bk as App del banco
    participant M as MacroDroid
    participant T as Tailscale
    participant W as /webhook/banco
    participant G as Gemini
    participant D as PostgreSQL
    participant A as App de Rachel

    Bk->>M: notificación push
    Note over M: trigger: notificación recibida<br/>filtrada por paquete del banco
    M->>T: POST { texto, app } + X-Rachel-Secreto
    T->>W: 100.x.y.z:8791

    W->>W: valida el secreto (timingSafeEqual)
    W-->>M: 200 OK
    Note over W,M: se contesta ANTES de procesar:<br/>MacroDroid reintenta ante fallo,<br/>y cada reintento sería otra fila

    W->>D: INSERT bank_notifications (texto crudo)
    Note over W,D: primero se guarda, pase lo que pase:<br/>si la extracción falla, el gasto se recupera

    W->>G: extraer(texto, esquema)
    G-->>W: { reconocido, monto, comercio, medio, confianza }

    alt no es un movimiento
        W->>D: UPDATE procesada=true, error="aviso de saldo"
        Note over W: un aviso de saldo o un código OTP<br/>no son compras
    else es una compra
        W->>W: huella = monto|comercio|día|medio
        W->>D: INSERT transactions (origen='notificacion')
        alt la huella ya existía
            D-->>W: 23505
            Note over W: duplicado: la notificación llegó dos veces
        else
            D-->>A: Realtime: la pantalla se actualiza sola
        end
    end
```

---

## 4 · Modelo de datos

Dos dominios en el mismo esquema: el tiempo (migraciones 0001-0007) y el dinero
(0008).

```mermaid
erDiagram
    settings ||--o{ contexts : "configura"
    contexts ||--o{ fixed_blocks : "clases y turnos"
    contexts ||--o{ tasks : "de qué vida"
    contexts ||--o{ events : "de qué vida"
    tasks ||--o{ tasks : "subtareas"
    tasks ||--o{ scheduled_blocks : "se reparte en"
    tasks ||--o{ reminders : "avisa de"
    scheduled_blocks ||--o{ reminders : "avisa de"
    events ||--o{ reminders : "avisa de"

    accounts ||--o{ transactions : "de dónde sale"
    categories ||--o{ transactions : "en qué se fue"
    transactions ||--o| bank_notifications : "vino de"

    settings {
        boolean id PK "fila única"
        text timezone
        int horas_max_por_dia
        bigint telegram_chat_id
    }
    tasks {
        uuid id PK
        uuid context_id FK
        uuid parent_id FK
        text titulo
        timestamptz fecha_limite
        timestamptz no_antes_de
        int duracion_estimada_min
        numeric peso_nota "0..1"
        text estado "CHECK"
    }
    scheduled_blocks {
        uuid id PK
        uuid task_id FK
        timestamptz inicio
        timestamptz fin
        text estado "sugerido|confirmado|..."
    }
    events {
        uuid id PK
        date fecha "civil, no instante"
        time hora_inicio "null = todo el día"
        text repetir "no|mensual|anual"
    }
    reminders {
        uuid id PK
        timestamptz enviar_en
        text tipo "CHECK, 8 valores"
        text estado "pendiente|enviado|fallido"
    }
    accounts {
        uuid id PK
        text nombre UK
        text tipo "efectivo|...|credito"
        numeric saldo_inicial
        numeric cupo_total "solo crédito"
        int dia_corte "solo crédito"
        int dia_limite_pago "solo crédito"
    }
    categories {
        uuid id PK
        text nombre UK
        text clase "gasto|ingreso"
        numeric presupuesto_mensual
    }
    transactions {
        uuid id PK
        uuid account_id FK
        uuid category_id FK
        text tipo "gasto|ingreso|..."
        numeric monto "siempre positivo"
        text origen "voz|foto|notificacion|..."
        numeric confianza "0..1"
        text estado "confirmada|por_revisar"
        text huella UK "índice único parcial"
        jsonb crudo
    }
    savings_goals {
        uuid id PK
        text nombre UK
        numeric objetivo
        numeric ahorrado
        date fecha_objetivo
    }
    bank_notifications {
        uuid id PK
        text texto "crudo, sin interpretar"
        boolean procesada
        text error
    }
```

### Cinco decisiones del modelo

**El signo no se guarda.** `transactions.monto` es siempre positivo y el
sentido lo pone `tipo`. Guardar las dos cosas permite que se contradigan: basta
un gasto de −30000 para que un resumen reste dos veces y nadie lo note hasta
que el total es absurdo.

**`huella` con índice único parcial.** El mismo gasto puede llegar por tres
caminos a la vez —la notificación del banco, la foto de la factura, y el modelo
llamando a la herramienta una vez por ronda—. El índice los cierra los tres en
la base, donde ninguno puede saltárselo. Es texto legible
(`85400.00|exito poblado|2026-09-17|credito`) y no un hash, para poder mirar dos
filas que colisionaron y ver por qué.

**`dia_corte` es un entero, no una fecha.** *"El 15 de cada mes"* es
recurrencia civil, igual que `events.fecha`. Y así la regla del 29/30/31 no se
reescribe: `v_tarjetas` se la pregunta a `rachel_ocurre()`, que ya la tiene y ya
está probada.

**Los tres campos de crédito van juntos o no va ninguno**, con un CHECK
acoplado. Así *"¿esto es una tarjeta?"* es una pregunta (`tipo = 'credito'`) y
no tres que puedan discrepar.

**La aritmética de dinero vive en SQL.** Saldos, cupos y porcentajes salen de
las vistas, en `numeric`. Los números de JavaScript son binarios y 0.1 + 0.2 no
da 0.3.

### Vistas

| Vista | Responde a |
|---|---|
| `v_agenda_horizonte` | Qué hay en los próximos 14 días |
| `v_carga_semanal` | Cuántas horas comprometidas por día, y si se pasa |
| `v_tareas_en_riesgo` | Qué no cabe antes de su fecha límite |
| `v_saldos` | Cuánto hay en cada cuenta |
| `v_tarjetas` | Cupo usado, disponible, próximo corte y fecha de pago |
| `v_flujo_mensual` | Ingresos, gastos y neto por mes |
| `v_gasto_por_categoria` | En qué se va el mes, contra el presupuesto |
| `v_metas` | Cuánto falta para cada meta y cuántos días quedan |

Todas con `security_invoker = true`: respetan las políticas de quien consulta.

---

## 5 · Seguridad

| Frente | Cómo |
|---|---|
| Claves de Gemini y Telegram | Solo en los secretos de Supabase y en `.env.local`. Nunca llegan al cliente |
| Acceso al backend local | Solo por el tailnet. Sin puertos abiertos, sin Funnel, sin URL pública |
| Webhook del banco | Secreto en cabecera, comparado con `timingSafeEqual` |
| Webhook de Telegram | `X-Telegram-Bot-Api-Secret-Token` verificado en `webhookAutentico()` |
| Base de datos | RLS activado en todas las tablas |

**Limitación conocida:** Rachel corre en modo usuario único. Las políticas RLS
permiten al rol `anon`, así que cualquiera con la URL del proyecto puede leer
los datos. Fue una decisión consciente para el taller; el paso a Supabase Auth
está descrito al final de [SETUP.md](SETUP.md) y consiste en cambiar
`using (true)` por `using (auth.uid() = owner_id)`.

---

## 6 · Verificación

Cada pieza tiene con qué comprobarse:

```powershell
# Módulos puros: planificador, fechas, saneamiento de dinero
node --test supabase/functions/_shared/*_test.ts

cd backend
npm run spike                                    # el código compartido corre en Node
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-finanzas.ts
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-agente-finanzas.ts
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-enrutador.ts
node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-ingesta.ts
```

Los que tocan la base crean datos con el prefijo `ZZ-prueba-` y los borran al
terminar, también si algo falla por el camino.
