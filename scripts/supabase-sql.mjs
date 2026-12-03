/**
 * Rachel · ejecutar SQL en Supabase sin contraseña de la base
 *
 *   node --env-file=.env.local scripts/supabase-sql.mjs archivo.sql [otro.sql …]
 *   node --env-file=.env.local scripts/supabase-sql.mjs -e "select 1"
 *
 * Usa la API de administración de Supabase con SUPABASE_ACCESS_TOKEN y
 * SUPABASE_PROJECT_REF de `.env.local`. No hace `supabase login`: nada queda
 * guardado fuera de este repo, así que no se mezcla con otras cuentas del PC.
 *
 * Cada archivo va en una sola petición. Si uno falla, se detiene y no sigue
 * con los demás: las migraciones van en orden.
 */

import { readFileSync } from 'node:fs';

const token = process.env.SUPABASE_ACCESS_TOKEN?.trim();
const ref = process.env.SUPABASE_PROJECT_REF?.trim();
if (!token || !ref) {
  console.error('Faltan SUPABASE_ACCESS_TOKEN y/o SUPABASE_PROJECT_REF en .env.local');
  process.exit(1);
}

const args = process.argv.slice(2);
const trabajos = args[0] === '-e'
  ? [{ nombre: '(consulta)', sql: args.slice(1).join(' ') }]
  : args.map((a) => ({ nombre: a, sql: readFileSync(a, 'utf8') }));

if (!trabajos.length) {
  console.error('Uso: scripts/supabase-sql.mjs archivo.sql … | -e "sql"');
  process.exit(1);
}

for (const { nombre, sql } of trabajos) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const texto = await r.text();
  if (!r.ok) {
    console.error(`✖ ${nombre}: HTTP ${r.status}\n${texto}`);
    process.exit(1);
  }
  console.log(`✔ ${nombre}`);
  if (args[0] === '-e') console.log(texto);
}
