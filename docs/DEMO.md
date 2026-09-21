# Guion del video

Entre 3 y 5 minutos. El taller exige tres cosas en pantalla, y el guion está
armado alrededor de ellas:

1. Voz desde el celular **por datos móviles, vía Tailscale**.
2. Un comando de secretaría **y** uno financiero.
3. El disparo automático de una transacción bancaria.

---

## Antes de grabar

Una lista corta, pero saltarse un punto se nota en el video.

- [ ] **WiFi apagado en el celular.** Es el requisito, y es lo primero que va a
      mirar quien evalúe. Que se vea la barra de estado.
- [ ] Tailscale conectado en el celular y en el PC. `tailscale status` en verde.
- [ ] `cd backend && npm start`. Comprobar `http://100.x.y.z:8791/salud` desde
      el celular **antes** de empezar a grabar.
- [ ] `urlBackend` puesta en `Version movil/src/config.js` con la IP `100.x`.
- [ ] La app abierta en Expo Go, con el orbe respondiendo.
- [ ] Una factura de papel a mano, con buena luz.
- [ ] MacroDroid activo, con el permiso de notificaciones dado.
- [ ] Datos de verdad cargados: al menos una cuenta y una tarjeta, y algunas
      tareas reales. Un sistema vacío no luce y además responde cosas raras.
- [ ] Volumen del celular arriba: Rachel habla, y su voz es medio video.

> **Red de seguridad:** si Tailscale se cae en mitad de la grabación, borrar
> `urlBackend` de `config.js` devuelve la app a la nube en un segundo. Todo
> sigue funcionando menos el correo. Mejor saberlo que improvisar.

---

## 1 · La conexión (30 s)

Esto no es relleno: es el 15% de la nota y hay que **enseñarlo**, no contarlo.

Plano del celular con el WiFi apagado y los datos móviles encendidos. Abre
Tailscale, se ve el PC conectado. Vuelve a Rachel.

> *"El celular está solo con datos móviles. No comparte red con mi computador:
> lo alcanza por una VPN mesh de Tailscale, por una IP privada que no está
> expuesta a internet."*

Opcional y contundente: abre el navegador del celular en
`http://100.x.y.z:8791/salud` y enseña el JSON.

---

## 2 · Comando financiero por voz (60 s)

Toca el orbe:

> *"Gasté treinta y dos mil pesos en el almuerzo en El Corral"*

Mientras responde, señala **la línea gris** encima de la respuesta:

```
→ finanzas: registra un gasto realizado en comida
```

> *"Ahí se ve cuál agente atendió la frase. No lo decidí yo con un `if`: lo
> decidió el modelo, y lo dice en cada turno."*

Segunda frase, para que se vea que consulta de verdad:

> *"¿En qué se me ha ido la plata este mes?"*

---

## 3 · La foto de la factura (45 s)

Toca el botón de la cámara, fotografía la factura de papel.

> *"Esto es lo mismo que acabo de decir por voz, pero sin decir nada. Gemini
> lee la imagen con salida estructurada y saca el total, el comercio y la
> categoría."*

Cuando Rachel confirme el registro, enseña la pestaña de datos: ahí está.

**Si la lectura falla en vivo:** no pasa nada, dilo. *"La confianza le salió
baja, así que quedó marcada como por revisar en vez de ensuciar las cuentas."*
Eso es una decisión de diseño, no un fallo — y explicarlo suma.

---

## 4 · La pregunta mixta (45 s) ← *el mejor momento*

Toca el orbe:

> *"¿Me alcanza para salir este fin de semana y tengo tiempo libre?"*

La línea gris ahora dice:

```
→ planeacion + finanzas: consulta dinero y tiempo disponible
```

> *"Esa frase toca dos agentes. El orquestador los eligió a los dos y combinó
> las dos respuestas en una sola: el saldo sale del agente financiero y los
> huecos del planificador."*

Es el caso de uso 5.2 del taller, textual. Si solo cabe un momento en el video,
es este.

---

## 5 · Comando de secretaría (30 s)

> *"¿Tengo correos sin leer?"*

Y después:

> *"Redáctale una excusa al profesor diciendo que estuve incapacitado"*

> *"Rachel deja el borrador en la carpeta de borradores. No manda nada sin que
> yo lo lea: un asistente que envía correos solo es un asistente que un día
> manda algo que no debía."*

---

## 6 · Ingesta cero-fricción (45 s) ← *el 20%*

Sin tocar el teléfono. Haz una compra real pequeña, o dispara la macro de
simulación.

Cuando entre la notificación del banco:

> *"No he tocado nada. MacroDroid vio la notificación, la mandó al webhook de
> mi servidor por Tailscale, y el backend la pasó por Gemini en modo JSON para
> sacar monto, comercio y medio de pago."*

La pantalla de Rachel se actualiza sola (Realtime de Postgres).

Y el remate, que es la parte que casi nadie enseña:

> *"Y si la misma notificación llega dos veces, no se duplica: cada movimiento
> tiene una huella —monto, comercio, día y medio— con un índice único en la
> base."*

Dispara la macro **otra vez** y enseña que no aparece una segunda fila.

---

## 7 · Cierre (30 s)

> *"Todo esto corre gratis: Supabase, Gemini y Telegram en capa gratuita
> permanente, y el servidor es mi propio portátil. El orquestador y los agentes
> son el mismo código en los dos sitios: Node lo ejecuta aquí y Deno en la nube,
> sin duplicar un archivo."*

Cierra apagando el backend local y mandando un mensaje por Telegram: sigue
respondiendo.

> *"Los recordatorios y Telegram viven en la nube a propósito. Si apago el
> computador, Rachel me sigue avisando."*

---

## Si preguntan

**¿Por qué no está todo en el servidor local?**
Porque un recordatorio a las siete de la mañana no puede depender de que el
portátil esté encendido. Lo que necesita el servidor propio está ahí: el
webhook, el enrutador y el correo, que necesita TCP crudo.

**¿Por qué Gemini y no un modelo local?**
Ollama es la otra opción del taller, pero mueve el costo al hardware. Gemini
tiene capa gratuita permanente y acepta texto, audio e imagen por la misma API:
la voz, las facturas y el enrutamiento usan la misma integración.

**¿El modelo hace las cuentas?**
No. Los LLM razonan mal con aritmética de horarios y de dinero. El planificador
es TypeScript determinista y los saldos salen de vistas SQL en `numeric`. El
modelo entiende y redacta; calcular es cosa del código.

**¿Y si se cae la cuota de Gemini?**
Cae en cascada por varios modelos, y si se agotan todos, el cliente responde con
un motor de reglas local. Degradado, pero no muerto.

**¿Cómo evitas gastos duplicados?**
Huella única en la base. Cierra los tres caminos a la vez: la notificación
repetida, la foto del gasto que el banco ya avisó, y el modelo llamando a la
herramienta dos veces en la misma conversación.
