# Los agentes

Rachel dejó de tener un solo oficio. Este documento explica cómo se reparte el
trabajo entre tres especialistas, quién decide a cuál va cada frase, y por qué
se eligió ese mecanismo y no otro.

---

## El problema que resuelve el enrutador

Gemini recibe todas las herramientas disponibles en **una sola lista plana**.
No hay forma de decirle *"estas quince son de agenda y estas diez de dinero"*:
llegan las veinticinco juntas, compitiendo por su atención.

Con un solo dominio eso no era un problema. Con tres:

| Agente | Herramientas |
|---|---|
| Planeación | 15 |
| Finanzas | 10 |
| Secretaría | ~5 |
| **Total** | **~30** |

A esa escala el modelo empieza a confundir `crear_tarea` con
`registrar_transaccion`, y `anotar_tarea` con `redactar_borrador`. Además, el
prompt del sistema pasaría de 120 líneas a más de 300, gastando contexto en
explicar tareas cuando la frase iba de dinero.

**La solución:** decidir primero de qué va la frase, y cargar solo lo necesario.

---

## Los tres agentes

```
                      ┌──────────────────┐
   "frase de Ethian"  │   ENRUTADOR      │
   ──────────────────▶│   (Gemini, JSON) │
                      └────────┬─────────┘
                               │ { agentes: [...], razon: "..." }
              ┌────────────────┼────────────────┐
              ▼                ▼                ▼
      ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
      │  PLANEACIÓN  │ │   FINANZAS   │ │  SECRETARÍA  │
      ├──────────────┤ ├──────────────┤ ├──────────────┤
      │ tareas       │ │ gastos       │ │ correo       │
      │ eventos      │ │ ingresos     │ │ borradores   │
      │ horarios     │ │ tarjetas     │ │ resúmenes    │
      │ planificar   │ │ metas        │ │              │
      │ 15 herram.   │ │ 10 herram.   │ │ pendiente    │
      └──────┬───────┘ └──────┬───────┘ └──────┬───────┘
             └────────────────┼────────────────┘
                              ▼
                   componer() concatena
              herramientas + secciones de prompt
                              │
                              ▼
                       conversar()
              (recibe una lista plana, como siempre)
```

Lo importante del último paso: **`conversar()` no sabe que existen los
agentes**. Recibe el mismo array de herramientas que recibía antes de todo
esto. Por eso el bucle de function calling no se tocó.

### Planeación · `_shared/tools.ts`

La Rachel original. Tareas, eventos, horarios, y la pregunta que define el
proyecto: *¿me alcanza el tiempo?* El planificador es TypeScript determinista
(`planner.ts`), no el modelo.

### Finanzas · `_shared/tools-finanzas.ts`

`registrar_transaccion`, `listar_transacciones`, `consultar_saldo`,
`resumen_gastos`, `estado_tarjetas`, `registrar_pago_tarjeta`, `crear_cuenta`,
`crear_meta_ahorro`, `abonar_meta`, `consultar_metas`.

Vive en `_shared/` y no en el backend local a propósito: no necesita nada que
solo Node tenga, y dejarlo ahí hace que **registrar un gasto por Telegram
funcione con el PC apagado**. Que es cuando se gasta el dinero: en la calle.

### Secretaría · `backend/src/agentes/secretaria/`

Correo por IMAP: listar no leídos, resumir un hilo, redactar un borrador.

Este sí vive solo en el backend local, y no por gusto: **IMAP necesita una
conexión TCP cruda, que las Edge Functions de Supabase no permiten**. Es el
único agente que obliga a tener servidor propio.

Rachel redacta pero **no envía**. El taller acepta *"dejándolos en estado
borrador o enviándolos previa confirmación"*, y un borrador no puede salir mal
en mitad de una demostración.

---

## Cómo decide el enrutador

Una llamada a Gemini con `responseSchema`, sin historial y sin herramientas —la
petición más barata que la API admite—, con tope de 40 tokens:

```json
{ "agentes": ["finanzas", "planeacion"],
  "razon": "Consulta sobre dinero y tiempo disponible para salir" }
```

Devolver un **array** y no un valor único es lo que cumple el requisito de
*"combinar información de ambos agentes en una sola respuesta"*.

### Por qué no una tabla de palabras clave

Es gratis y responde en cero milisegundos. Está implementada —como respaldo— en
`enrutarPorPalabras()`. Pero como decisión principal falla justo donde importa:

> *"¿Cuánto gasté en almuerzos esta semana y me alcanza el tiempo para el
> parcial?"*

Ninguna lista de palabras sabe que eso son dos agentes. Reconoce *"gasté"* y
para ahí.

### Por qué no dejar las treinta herramientas planas

Porque entonces no hay enrutador que demostrar, y porque a esa escala el modelo
se equivoca de herramienta. Es el problema del que partimos.

### Lo que cuesta

Una petición más por turno. Un turno de voz ya costaba entre dos y cuatro
(transcripción + rondas de conversación), así que el enrutador añade entre un
25% y un 50%. Con ~1.500 peticiones diarias en la capa gratuita y unos 50 turnos
al día, sobra holgura.

Lo que sí se vigila es la **latencia**: el enrutador tiene un presupuesto propio
de 6 segundos que no puede comerse los 45 de la conversación.

### Cuando falla

Nunca se rompe el turno. Hay tres niveles:

```
   Gemini responde        →  como: "ia"          (lo normal)
   Gemini falla o tarda   →  como: "palabras"    (tabla de palabras clave)
   Tampoco decide         →  como: "respaldo"    (planeación, la de siempre)
```

La única excepción es el 429 con todos los modelos agotados: ese se propaga
para que el cliente caiga a su motor de reglas local, porque seguir hasta
`conversar()` solo gastaría otro 429.

---

## Resultados medidos

14 frases de prueba, todas acertadas
([backend/verificar-enrutador.ts](../backend/verificar-enrutador.ts)):

| Frase | Agentes |
|---|---|
| *"¿Qué tengo pendiente esta semana?"* | planeacion |
| *"Gasté treinta mil en el almuerzo"* | finanzas |
| *"¿Cuándo corta mi tarjeta?"* | finanzas |
| *"¿El decano me respondió el correo?"* | secretaria |
| *"¿Cuánto dinero me queda para salir este fin de semana?"* | **planeacion + finanzas** |
| *"Anota que pagué el arriendo y recuérdame renovarlo"* | **finanzas + planeacion** |
| *"¿Cuánto gasté en almuerzos y me alcanza el tiempo para el parcial?"* | **finanzas + planeacion** |

Ejemplo real de respuesta combinada:

> **Ethian:** ¿Me alcanza para salir este fin de semana y tengo tiempo libre?
>
> **→ planeacion + finanzas**
>
> **Rachel:** *"Ethian, no tengo ninguna cuenta registrada todavía, así que no
> sé cuánto dinero tienes disponible para salir. De tiempo estás libre el
> sábado a partir de las dos y media de la tarde y el domingo casi todo el
> día, aparte de unos turnos fijos que tienes por ahí."*

---

## Se ve en pantalla

El campo `razon` viaja en cada respuesta y la app lo pinta en gris encima de lo
que Rachel contesta:

```
  → finanzas + planeacion: consulta gastos y tiempo disponible
  Ethian, este mes llevas…
```

No es información de depuración. Es lo que convierte *"el orquestador decide
solo"* de una afirmación en algo que se ve en cada turno. Y no cuesta ninguna
petición extra: viaja en el mismo JSON que ya se devolvía.

---

## Dos entradas que no pasan por el enrutador

Hay dos casos donde preguntarle al modelo sería gastar una petición en algo que
ya se sabe:

- **Una foto de una factura** es dinero por definición → va directa a finanzas.
- **Una notificación del banco** no conversa siquiera: entra por el webhook,
  se extrae con `responseSchema` y se inserta. Ver
  [ARQUITECTURA.md §3](ARQUITECTURA.md#3--diagrama-de-secuencia--ingesta-sin-fricción).
