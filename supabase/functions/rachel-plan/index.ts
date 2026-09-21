/**
 * Rachel · endpoint del planificador
 *
 * Sin IA de por medio: entra una petición, sale un plan calculado. Existe
 * separado de `rachel-chat` para poder pulsar "replanificar" en la interfaz
 * sin gastar cuota de Gemini, y para poder probar el algoritmo aislado.
 *
 *   POST { "accion": "planificar" }  → recalcula y propone
 *   POST { "accion": "confirmar" }   → acepta lo propuesto y activa avisos
 *   POST { "accion": "descartar" }   → borra las propuestas
 */

import { confirmarPlan, generarPlan } from '../_shared/plan-service.ts';
import { admin, json, preflight } from '../_shared/db.ts';

Deno.serve(async (req: Request) => {
  const opciones = preflight(req);
  if (opciones) return opciones;

  if (req.method !== 'POST') return json({ error: 'Solo POST.' }, 405);

  try {
    const { accion = 'planificar' } = await req.json().catch(() => ({}));
    const sb = admin();

    switch (accion) {
      case 'planificar': {
        const { resultado, resumen } = await generarPlan(sb);
        return json({
          resumen,
          sugerencias: resultado.sugerencias,
          riesgos: resultado.riesgos,
          carga_por_dia: resultado.cargaPorDia,
        });
      }

      case 'confirmar':
        return json(await confirmarPlan(sb));

      case 'descartar': {
        const { data, error } = await sb
          .from('scheduled_blocks')
          .delete()
          .eq('estado', 'sugerido')
          .select('id');
        if (error) throw error;
        return json({ descartados: data?.length ?? 0 });
      }

      default:
        return json({ error: `Acción desconocida: ${accion}` }, 400);
    }
  } catch (e) {
    const err = e as Error;
    console.error('[rachel-plan]', err);
    return json({ error: err.message }, 500);
  }
});
