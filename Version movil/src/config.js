/**
 * Rachel Móvil · configuración del cliente
 *
 * Aquí SOLO va la `anon key`, que está diseñada para ser pública y va protegida
 * por las políticas RLS. La `service_role key`, la de Gemini y el token de Telegram
 * viven exclusivamente en los secretos de Supabase.
 *
 * Si alguna de esas tres aparece en este archivo, algo se hizo mal.
 */

export const CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',

  /* ── Voz ── */
  idiomaVoz: 'es-CO',
  velocidadVoz: 1.05,

  /* ── Grabación ──
   * Mono a 16 kHz es de sobra para voz y deja 20 s en ~80 KB, que es lo que
   * hay que subir a Gemini en cada frase. Subirlo no mejora la transcripción;
   * solo hace la espera más larga.
   */
  msMaximosGrabando: 20_000,   // tope duro: nadie habla 20 s de un tirón
  msSilencioParaCortar: 1_200, // silencio que da la frase por terminada
  msMinimoGrabando: 600,       // antes de esto no se corta, aunque haya silencio
  umbralVoz: 0.10,             // nivel normalizado 0..1 que cuenta como "habla"

  /* ── Red ── */
  msTimeoutChat: 60_000,       // el backend tiene 45 s de presupuesto interno

  /* Una foto son ~200 KB que hay que subir ANTES de que Gemini empiece a
   * leerla, y desde datos móviles eso no es instantáneo. */
  msTimeoutFoto: 90_000,

  /* ── El orquestador local ──
   *
   * Vacío = Rachel habla con la Edge Function en Supabase, como siempre.
   * Con una IP de Tailscale (100.x.y.z) habla con el backend del PC, que es
   * donde viven el enrutador de agentes, el webhook del banco y el correo.
   *
   * Se rellena con la IP que da `tailscale ip -4` en el PC. Cambiar esta línea
   * es todo lo que hace falta para pasar de la nube al servidor local y al
   * revés — útil si algo se tuerce en mitad de la demo.
   *
   *   urlBackend: 'http://100.101.102.103:8791',
   */
  urlBackend: '',
};

export const HAY_BACKEND = Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey);
