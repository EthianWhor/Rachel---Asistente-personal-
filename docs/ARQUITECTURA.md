# Arquitectura

Documento técnico de Rachel: cómo está repartido el sistema, qué recorre una
petición de principio a fin, y cómo está modelada la base de datos.

---

## 1 · Topología

Todo vive en la nube: así Rachel responde y recuerda con el PC apagado.

```
                ┌──────────────────────────────────────────┐
   Telegram ──▶ │         Supabase (nube)                  │
                │  PostgreSQL + RLS + pg_cron              │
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

| Función | Qué hace |
|---|---|
| `telegram-webhook` | Recibe mensajes y botones del bot, enruta a los agentes y responde |
| `send-reminders` | La llama pg_cron: resumen diario, avisos de bloques, entregas y eventos |
| `rachel-plan` | Genera y confirma el plan de la semana |
| `rachel-chat` | Puerta HTTP de la conversación (texto, audio o foto); base para WhatsApp |

`supabase/functions/_shared/` tiene toda la lógica y lo comparten las cuatro.

> La versión del taller tenía además una app Expo y un orquestador local en
> Node al que el celular llegaba por Tailscale. Está en la rama `v1-taller`.

---

## 2 · Diagrama de secuencia · un mensaje por Telegram

```mermaid
sequenceDiagram
    autonumber
    actor E as Ethian
    participant T as Telegram
    participant W as telegram-webhook
    participant G as Gemini
    participant D as PostgreSQL

    E->>T: "¿cuánto gasté y me alcanza el tiempo?"
    T->>W: POST + X-Telegram-Bot-Api-Secret-Token
    W->>W: webhookAutentico()

    rect rgb(240, 240, 250)
        Note over W,G: Enrutamiento
        W->>G: extraer(frase, esquema de ruta)
        G-->>W: { agentes: [finanzas, planeacion] }
    end

    Note over W: componer() concatena<br/>los dos juegos de herramientas<br/>y las dos secciones del prompt

    loop hasta 4 rondas
        W->>G: conversar(sistema, herramientas)
        G-->>W: functionCall
        W->>D: SELECT / INSERT
        D-->>W: filas
        W->>G: functionResponse
    end

    G-->>W: respuesta redactada
    W->>D: guardar turno
    W->>T: sendMessage
    T-->>E: respuesta
```

**Decisión visible en el diagrama:** el enrutamiento es una llamada aparte,
antes del bucle, con su propio presupuesto de tiempo.

---

## 3 · Modelo de datos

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

## 4 · Seguridad

| Frente | Cómo |
|---|---|
| Claves de Gemini y Telegram | Solo en los secretos de Supabase y en `.env.local`. Nunca llegan al cliente |
| Webhook de Telegram | `X-Telegram-Bot-Api-Secret-Token` verificado en `webhookAutentico()` |
| Base de datos | RLS activado en todas las tablas |

**Limitación conocida:** Rachel corre en modo usuario único. Las políticas RLS
permiten al rol `anon`, así que cualquiera con la URL del proyecto puede leer
los datos. Fue una decisión consciente para el taller; el paso a Supabase Auth
está descrito al final de [SETUP.md](SETUP.md) y consiste en cambiar
`using (true)` por `using (auth.uid() = owner_id)`.

---

## 5 · Verificación

```powershell
# Módulos puros: planificador, fechas, saneamiento de dinero
node --test supabase/functions/_shared/*_test.ts
```
