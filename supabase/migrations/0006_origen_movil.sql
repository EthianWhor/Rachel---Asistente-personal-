-- ═══════════════════════════════════════════════════════════
-- Rachel · 0006 · registrar las conversaciones que llegan de la app
--
-- Hasta ahora `conversations.origen` solo admitía 'web' y 'telegram'. La app
-- nativa es una tercera vía y conviene distinguirla: si mañana algo se
-- transcribe mal, poder filtrar por origen dice de golpe si el problema está
-- en el micrófono del celular o en el teclado.
--
-- Sin esto, cada frase dicha desde la app fallaría al guardarse con
-- "violates check constraint conversations_origen_check", y la conversación
-- perdería la memoria de los últimos turnos.
-- ═══════════════════════════════════════════════════════════

alter table conversations
  drop constraint if exists conversations_origen_check;

alter table conversations
  add constraint conversations_origen_check
  check (origen in ('web', 'telegram', 'movil'));
