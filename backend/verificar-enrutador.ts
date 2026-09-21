/**
 * Rachel · comprobación del enrutador
 *
 * Le pasa frases reales y mira a qué agentes las manda. Comprueba dos cosas
 * distintas y ambas importan:
 *
 *   · el camino con IA, que es el que se evalúa como "autonomía del
 *     orquestador" y el único que sabe combinar dos agentes en una frase;
 *   · el respaldo por palabras clave, que es lo que responde cuando Gemini
 *     está saturado y no puede quedarse callado.
 *
 * Las frases mixtas son las que de verdad prueban algo: una lista de palabras
 * sabe reconocer "gasté", pero solo el clasificador entiende que "¿me alcanza
 * para salir el sábado?" necesita mirar el dinero Y la agenda.
 *
 *   node --import ./src/compat/arranque.ts --env-file=../.env.local verificar-enrutador.ts
 */

import { enrutar, enrutarPorPalabras, type IdAgente } from '../supabase/functions/_shared/agentes.ts';

interface Caso {
  frase: string;
  /** Los que tienen que estar. Puede devolver más sin fallar. */
  espera: IdAgente[];
  /** Si true, se exige exactamente ese conjunto. */
  exacto?: boolean;
}

const CASOS: Caso[] = [
  /* ── Solo agenda ── */
  { frase: '¿Qué tengo pendiente esta semana?', espera: ['planeacion'], exacto: true },
  { frase: 'Tengo un parcial de móvil el jueves, me toma como cinco horas', espera: ['planeacion'], exacto: true },
  { frase: 'Ya terminé el informe del trabajo B', espera: ['planeacion'], exacto: true },
  { frase: 'Planifícame la semana', espera: ['planeacion'], exacto: true },

  /* ── Solo dinero ── */
  { frase: 'Gasté treinta mil en el almuerzo', espera: ['finanzas'], exacto: true },
  { frase: '¿Cuánto me queda en la cuenta?', espera: ['finanzas'], exacto: true },
  { frase: '¿Cuándo corta mi tarjeta?', espera: ['finanzas'], exacto: true },
  { frase: 'Abona cincuenta mil al fondo de emergencia', espera: ['finanzas'], exacto: true },
  { frase: '¿En qué se me fue la plata este mes?', espera: ['finanzas'], exacto: true },

  /* ── Solo correo ── */
  { frase: '¿El decano me respondió el correo?', espera: ['secretaria'], exacto: true },
  { frase: 'Redáctale una excusa al profesor por incapacidad médica', espera: ['secretaria'] },

  /* ── Mixtas: lo que ninguna tabla de palabras resuelve ── */
  { frase: '¿Cuánto dinero me queda disponible para salir este fin de semana?', espera: ['finanzas'] },
  { frase: 'Anota que pagué el arriendo y recuérdame renovarlo el mes que viene', espera: ['finanzas', 'planeacion'] },
  { frase: '¿Cuánto gasté en almuerzos esta semana y me alcanza el tiempo para el parcial?', espera: ['finanzas', 'planeacion'] },
];

let fallos = 0;
const marca = (ok: boolean) => (ok ? '  ok  ' : ' FALLA');

console.log('\n── Enrutador: el camino con IA ──\n');

for (const caso of CASOS) {
  try {
    const ruta = await enrutar(caso.frase);
    const tiene = caso.espera.every((a) => ruta.agentes.includes(a));
    const ok = caso.exacto
      ? tiene && ruta.agentes.length === caso.espera.length
      : tiene;

    if (!ok) fallos += 1;
    console.log(`${marca(ok)}  "${caso.frase.slice(0, 58)}${caso.frase.length > 58 ? '…' : ''}"`);
    console.log(`          → ${ruta.agentes.join(' + ')}  [${ruta.como}]  ${ruta.razon}`);
    if (!ok) console.log(`          esperaba: ${caso.espera.join(' + ')}${caso.exacto ? ' (exacto)' : ''}`);
  } catch (e) {
    fallos += 1;
    console.log(`${marca(false)}  "${caso.frase.slice(0, 58)}"  ·  ${(e as Error).message}`);
  }
}

console.log('\n── El respaldo, sin IA ──\n');

const RESPALDO: [string, IdAgente][] = [
  ['gasté treinta mil en el almuerzo', 'finanzas'],
  ['qué tareas tengo pendientes', 'planeacion'],
  ['revisa mi correo', 'secretaria'],
  ['cuánto tengo en la cuenta', 'finanzas'],
];

for (const [frase, esperado] of RESPALDO) {
  const agentes = enrutarPorPalabras(frase);
  const ok = agentes.includes(esperado);
  if (!ok) fallos += 1;
  console.log(`${marca(ok)}  "${frase}"  →  ${agentes.join(' + ') || '(ninguno)'}`);
}

// Una frase sin ninguna pista no debe devolver nada: es lo que hace que
// `enrutar` sepa que tiene que caer al último recurso en vez de creerse esto.
const vacio = enrutarPorPalabras('hola rachel');
console.log(`${marca(vacio.length === 0)}  "hola rachel" no dispara ninguna pista  ·  ${vacio.join(', ') || 'ninguna'}`);
if (vacio.length !== 0) fallos += 1;

console.log(
  fallos === 0
    ? '\n✔ El enrutador manda cada frase a quien toca.\n'
    : `\n✖ ${fallos} caso(s) fallaron.\n`,
);
process.exit(fallos === 0 ? 0 : 1);
