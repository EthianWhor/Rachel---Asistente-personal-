-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0008_finanzas.sql
--
-- Rachel sabía responder "¿me alcanza el tiempo?" y no tenía forma de
-- responder "¿me alcanza la plata?", que para alguien que estudia y trabaja en
-- dos sitios es la misma pregunta hecha con otra unidad. Efecto observado: un
-- "gasté treinta mil en el almuerzo" no tenía dónde caer, y las tarjetas —cupo,
-- corte, fecha de pago— vivían en la memoria de Ethian, que es exactamente el
-- sitio del que este proyecto intenta sacarlas.
--
-- EL SIGNO NO SE GUARDA
--
-- `monto` es siempre positivo y el sentido lo pone `tipo`. Guardar las dos
-- cosas permite que se contradigan: basta un gasto de -30000 para que un
-- resumen mensual reste dos veces y nadie lo note hasta que el total es
-- absurdo. Con una sola fuente de verdad ese bug no se puede escribir.
--
-- LA ARITMÉTICA VIVE AQUÍ, NO EN JAVASCRIPT
--
-- Los saldos, los cupos y los porcentajes se calculan en las vistas, en
-- `numeric`. Es la misma división que ya hay entre `planner.ts` y Gemini: el
-- modelo entiende, el código calcula. Con dinero hay un motivo extra — los
-- `number` de JS son binarios y 0.1 + 0.2 no da 0.3. Ningún total de este
-- esquema debe pasar por un float.
--
-- LA HUELLA
--
-- `transactions.huella` es la columna más importante del archivo. El mismo
-- gasto puede llegar por tres caminos a la vez: la notificación del banco que
-- MacroDroid reenvía, la foto de la factura, y el propio Gemini llamando a la
-- herramienta una vez por ronda —que ya pasó de verdad con las tareas, cinco
-- idénticas en 1,3 segundos—. Un índice único sobre la huella cierra los tres
-- caminos de una vez, en la base, donde ninguno de los tres puede saltárselo.
-- ═══════════════════════════════════════════════════════════════


-- ─────────────────────────────────────────────────────────────
-- accounts · de dónde sale y a dónde entra
--
-- Las tarjetas de crédito viven en esta misma tabla y no en una aparte. Una
-- tarjeta es una cuenta con tres datos más, y separarlas obligaría a unir dos
-- tablas para la pregunta más común ("¿cuánto tengo en total?").
-- ─────────────────────────────────────────────────────────────
create table if not exists accounts (
  id              uuid        primary key default gen_random_uuid(),
  nombre          text        not null unique,
  tipo            text        not null default 'efectivo'
                    check (tipo in ('efectivo', 'ahorros', 'corriente',
                                    'credito', 'billetera')),

  -- Lo que había el día que se registró la cuenta. El saldo de hoy se deriva
  -- sumando movimientos: ver v_saldos.
  saldo_inicial   numeric(14,2) not null default 0,
  moneda          text        not null default 'COP',
  activa          boolean     not null default true,

  -- ── Solo tarjetas de crédito ──
  cupo_total      numeric(14,2) check (cupo_total is null or cupo_total > 0),
  dia_corte       int         check (dia_corte is null or dia_corte between 1 and 31),
  dia_limite_pago int         check (dia_limite_pago is null or dia_limite_pago between 1 and 31),

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- Mismo criterio que events_hora_y_duracion (0007): los tres campos van
  -- juntos o no va ninguno, y solo si es de crédito. Así "¿esto es una
  -- tarjeta?" es UNA pregunta (`tipo = 'credito'`) y no tres que puedan
  -- discrepar — una tarjeta sin cupo rompería el cálculo de disponible en
  -- silencio, devolviendo null en vez de fallar.
  constraint accounts_credito_completo check (
    (tipo = 'credito') = (cupo_total      is not null
                      and dia_corte       is not null
                      and dia_limite_pago is not null)
  )
);

comment on column accounts.dia_corte is
  'Día del mes en que corta la facturación, 1-31. Es recurrencia civil, no un '
  'instante: por eso es int y no date, igual que events.fecha es date. El 29, '
  '30 y 31 en meses cortos los resuelve rachel_ocurre().';


-- ─────────────────────────────────────────────────────────────
-- categories · en qué se va la plata
-- ─────────────────────────────────────────────────────────────
create table if not exists categories (
  id                  uuid        primary key default gen_random_uuid(),
  nombre              text        not null unique,
  clase               text        not null default 'gasto'
                        check (clase in ('gasto', 'ingreso')),
  color               text        not null default '#7B2FF7'
                        check (color ~ '^#[0-9A-Fa-f]{6}$'),

  -- Null = esta categoría no se vigila. Con valor, v_gasto_por_categoria
  -- calcula cuánto se lleva consumido del mes.
  presupuesto_mensual numeric(14,2)
                        check (presupuesto_mensual is null or presupuesto_mensual > 0),

  created_at          timestamptz not null default now()
);


-- ─────────────────────────────────────────────────────────────
-- transactions · el movimiento
-- ─────────────────────────────────────────────────────────────
create table if not exists transactions (
  id          uuid        primary key default gen_random_uuid(),

  -- set null y no cascade: borrar una cuenta no puede borrar el historial de
  -- gastos. El pasado ocurrió aunque la cuenta ya no exista.
  account_id  uuid        references accounts(id)   on delete set null,
  category_id uuid        references categories(id) on delete set null,

  tipo        text        not null default 'gasto'
                check (tipo in ('gasto', 'ingreso', 'transferencia', 'pago_tarjeta')),

  -- Siempre positivo. El sentido lo pone `tipo` — ver la cabecera.
  monto       numeric(14,2) not null check (monto > 0),
  moneda      text        not null default 'COP',

  comercio    text,
  descripcion text,
  ocurrio_en  timestamptz not null default now(),

  medio       text        check (medio is null or medio in (
                'efectivo', 'debito', 'credito', 'transferencia',
                'pse', 'nequi', 'daviplata')),

  -- Por dónde entró. No es decorado: es lo que permite demostrar que una
  -- transacción la registró el celular solo, y lo que deja auditar de qué
  -- canal salen los datos malos cuando algo no cuadra.
  origen      text        not null default 'manual'
                check (origen in ('voz', 'foto', 'notificacion', 'manual', 'telegram')),

  -- Lo que Gemini extrajo de una foto o de una notificación puede estar mal.
  -- Si no está seguro, la fila entra como 'por_revisar' y las vistas la
  -- ignoran: un dato dudoso no puede ensuciar el flujo de caja sin avisar.
  confianza   numeric(3,2) check (confianza is null or confianza between 0 and 1),
  estado      text        not null default 'confirmada'
                check (estado in ('confirmada', 'por_revisar', 'descartada')),

  -- El texto original de la notificación, o la extracción íntegra de la
  -- factura. Cuando un monto salga raro, aquí está de dónde vino.
  crudo       jsonb,

  -- Ver la cabecera. La calcula el backend antes de insertar.
  huella      text,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on column transactions.huella is
  'Hash de monto|comercio normalizado|fecha local|medio. Un índice único la '
  'usa para que el mismo gasto no entre dos veces aunque lleguen la '
  'notificación del banco, la foto de la factura y la herramienta de voz.';

comment on column transactions.tipo is
  'pago_tarjeta se registra SOBRE la tarjeta (account_id = la de crédito) y '
  'reduce su deuda. Si además quiere verse salir el dinero de la cuenta de '
  'origen, eso es un gasto aparte.';

-- El índice que hace cumplir la idempotencia. Parcial por dos motivos: una
-- fila descartada no debe bloquear que la buena entre, y las filas sin huella
-- (las creadas a mano en SQL) no tienen por qué competir entre ellas.
create unique index if not exists transactions_huella_idx
  on transactions (huella)
  where huella is not null and estado <> 'descartada';

create index if not exists transactions_recientes_idx
  on transactions (ocurrio_en desc)
  where estado <> 'descartada';

create index if not exists transactions_account_idx  on transactions (account_id);
create index if not exists transactions_category_idx on transactions (category_id);


-- ─────────────────────────────────────────────────────────────
-- savings_goals · para qué se está guardando
-- ─────────────────────────────────────────────────────────────
create table if not exists savings_goals (
  id             uuid        primary key default gen_random_uuid(),
  nombre         text        not null unique,
  objetivo       numeric(14,2) not null check (objetivo > 0),
  ahorrado       numeric(14,2) not null default 0 check (ahorrado >= 0),
  fecha_objetivo date,
  estado         text        not null default 'activa'
                   check (estado in ('activa', 'cumplida', 'cancelada')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);


-- ─────────────────────────────────────────────────────────────
-- bank_notifications · lo que llegó del celular, antes de interpretarlo
--
-- La notificación se guarda ANTES de pasarla por Gemini. Si la extracción
-- falla —formato nuevo del banco, cuota agotada, un 503— el texto queda y la
-- transacción se puede recuperar después. Sin esta tabla, un fallo de
-- extracción es un gasto que desaparece sin dejar rastro, que es el peor modo
-- de fallo posible para una ingesta automática: silencioso.
-- ─────────────────────────────────────────────────────────────
create table if not exists bank_notifications (
  id             uuid        primary key default gen_random_uuid(),
  texto          text        not null,
  app            text,
  recibido_en    timestamptz not null default now(),
  procesada      boolean     not null default false,
  transaction_id uuid        references transactions(id) on delete set null,
  error          text
);

create index if not exists bank_notifications_pendientes_idx
  on bank_notifications (recibido_en desc) where not procesada;


-- ═══════════════════════════════════════════════════════════════
-- Triggers
-- ═══════════════════════════════════════════════════════════════

drop trigger if exists accounts_updated_at on accounts;
create trigger accounts_updated_at
  before update on accounts
  for each row execute function set_updated_at();

drop trigger if exists transactions_updated_at on transactions;
create trigger transactions_updated_at
  before update on transactions
  for each row execute function set_updated_at();

drop trigger if exists savings_goals_updated_at on savings_goals;
create trigger savings_goals_updated_at
  before update on savings_goals
  for each row execute function set_updated_at();


-- Una meta que llega a su objetivo se cierra sola. Mismo criterio que
-- tasks_limpiar_al_completar (0004): hay cuatro caminos de escritura —voz,
-- Telegram, web y SQL a mano— y la regla tiene que valer para los cuatro, así
-- que vive en la base y no en el código que la llama.
create or replace function savings_goals_cerrar_al_cumplir() returns trigger
language plpgsql as $$
begin
  if new.estado = 'activa' and new.ahorrado >= new.objetivo then
    new.estado := 'cumplida';
  end if;
  return new;
end;
$$;

-- BEFORE, no AFTER: modifica la fila que se está guardando, no otra tabla.
drop trigger if exists savings_goals_cerrar on savings_goals;
create trigger savings_goals_cerrar
  before insert or update of ahorrado on savings_goals
  for each row execute function savings_goals_cerrar_al_cumplir();


-- ═══════════════════════════════════════════════════════════════
-- Semilla de categorías
--
-- Van en la migración y no en seed.sql porque no son datos de Ethian: son el
-- vocabulario con el que Gemini clasifica. Sin ellas, la primera transacción
-- que llegue por el webhook no tendría dónde encajar, y la ingesta automática
-- tiene que funcionar desde el minuto uno, sin que nadie prepare nada.
-- ═══════════════════════════════════════════════════════════════
insert into categories (nombre, clase, color, presupuesto_mensual) values
  ('Mercado',        'gasto',   '#3FD2C7', null),
  ('Comida fuera',   'gasto',   '#FF8A3D', null),
  ('Transporte',     'gasto',   '#7B2FF7', null),
  ('Servicios',      'gasto',   '#4A9EFF', null),
  ('Arriendo',       'gasto',   '#E0457B', null),
  ('Suscripciones',  'gasto',   '#9B5DE5', null),
  ('Educación',      'gasto',   '#00BBF9', null),
  ('Salud',          'gasto',   '#00F5D4', null),
  ('Ocio',           'gasto',   '#FEE440', null),
  ('Otros gastos',   'gasto',   '#8A8F98', null),
  ('Salario',        'ingreso', '#4ADE80', null),
  ('Otros ingresos', 'ingreso', '#22C55E', null)
on conflict (nombre) do nothing;


-- ═══════════════════════════════════════════════════════════════
-- Vistas
--
-- security_invoker = true, como todas las de 0002: respetan las políticas de
-- quien consulta, no las del dueño.
-- ═══════════════════════════════════════════════════════════════

-- ── v_saldos · cuánto hay en cada cuenta que no es tarjeta ──
create or replace view v_saldos with (security_invoker = true) as
  select
    a.id,
    a.nombre,
    a.tipo,
    a.moneda,
    a.saldo_inicial,
    coalesce(sum(case t.tipo
      when 'ingreso'       then  t.monto
      when 'gasto'         then -t.monto
      when 'transferencia' then -t.monto
      else 0
    end), 0)                                        as movimiento,
    a.saldo_inicial + coalesce(sum(case t.tipo
      when 'ingreso'       then  t.monto
      when 'gasto'         then -t.monto
      when 'transferencia' then -t.monto
      else 0
    end), 0)                                        as saldo
  from accounts a
  left join transactions t
    on t.account_id = a.id
   and t.estado     = 'confirmada'
  where a.activa
    and a.tipo <> 'credito'
  group by a.id, a.nombre, a.tipo, a.moneda, a.saldo_inicial
  order by a.nombre;


-- ── v_tarjetas · cupo, deuda y las dos fechas que importan ──
--
-- El próximo corte y el próximo pago se calculan buscando el primer día de los
-- próximos dos meses que cumple la recurrencia. La regla del 29/30/31 no se
-- reescribe: se le pregunta a rachel_ocurre(), que ya la tiene y ya está
-- probada en events_test.ts. La fecha ancla (año 2000) solo aporta el día del
-- mes; el año da igual mientras sea pasado.
create or replace view v_tarjetas with (security_invoker = true) as
  with deuda as (
    select
      a.id,
      coalesce(sum(case t.tipo
        when 'gasto'        then  t.monto
        when 'pago_tarjeta' then -t.monto
        else 0
      end), 0) as usado
    from accounts a
    left join transactions t
      on t.account_id = a.id
     and t.estado     = 'confirmada'
    where a.tipo = 'credito'
    group by a.id
  )
  select
    a.id,
    a.nombre,
    a.moneda,
    a.cupo_total,
    d.usado                                            as cupo_usado,
    a.cupo_total - d.usado                             as cupo_disponible,
    round(100 * d.usado / a.cupo_total, 1)             as pct_usado,
    a.dia_corte,
    a.dia_limite_pago,
    (select min(g.d)::date
       from generate_series(rachel_hoy(), rachel_hoy() + 62, interval '1 day') g(d)
      where rachel_ocurre(make_date(2000, 1, a.dia_corte), 'mensual', g.d::date))
                                                       as proximo_corte,
    (select min(g.d)::date
       from generate_series(rachel_hoy(), rachel_hoy() + 62, interval '1 day') g(d)
      where rachel_ocurre(make_date(2000, 1, a.dia_limite_pago), 'mensual', g.d::date))
                                                       as proximo_pago
  from accounts a
  join deuda d on d.id = a.id
  where a.activa
  order by a.nombre;


-- ── v_flujo_mensual · entra, sale, queda ──
create or replace view v_flujo_mensual with (security_invoker = true) as
  select
    to_char(date_trunc('month', t.ocurrio_en at time zone rachel_tz()), 'YYYY-MM') as mes,
    sum(case when t.tipo = 'ingreso' then t.monto else 0 end)                      as ingresos,
    sum(case when t.tipo = 'gasto'   then t.monto else 0 end)                      as gastos,
    sum(case t.tipo when 'ingreso' then t.monto when 'gasto' then -t.monto else 0 end) as neto,
    count(*)                                                                       as movimientos
  from transactions t
  where t.estado = 'confirmada'
  group by 1
  order by 1 desc;


-- ── v_gasto_por_categoria · el mes en curso, contra el presupuesto ──
create or replace view v_gasto_por_categoria with (security_invoker = true) as
  select
    c.id,
    c.nombre,
    c.color,
    c.presupuesto_mensual,
    coalesce(sum(t.monto), 0)                                      as gastado,
    case when c.presupuesto_mensual is null then null
         else round(100 * coalesce(sum(t.monto), 0) / c.presupuesto_mensual, 1)
    end                                                            as pct_presupuesto,
    case when c.presupuesto_mensual is null then false
         else coalesce(sum(t.monto), 0) > c.presupuesto_mensual
    end                                                            as excedido
  from categories c
  left join transactions t
    on t.category_id = c.id
   and t.tipo        = 'gasto'
   and t.estado      = 'confirmada'
   and date_trunc('month', t.ocurrio_en at time zone rachel_tz())
     = date_trunc('month', rachel_hoy()::timestamp)
  where c.clase = 'gasto'
  group by c.id, c.nombre, c.color, c.presupuesto_mensual
  order by gastado desc;


-- ── v_metas · cuánto falta y si da tiempo ──
create or replace view v_metas with (security_invoker = true) as
  select
    m.id,
    m.nombre,
    m.objetivo,
    m.ahorrado,
    m.objetivo - m.ahorrado                          as falta,
    round(100 * m.ahorrado / m.objetivo, 1)          as pct,
    m.fecha_objetivo,
    case when m.fecha_objetivo is null then null
         else (m.fecha_objetivo - rachel_hoy())
    end                                              as dias_restantes,
    m.estado
  from savings_goals m
  where m.estado = 'activa'
  order by m.fecha_objetivo nulls last, m.nombre;


-- ═══════════════════════════════════════════════════════════════
-- Row Level Security · modo usuario único (ver la nota de 0001)
-- ═══════════════════════════════════════════════════════════════
do $$
declare t text;
begin
  foreach t in array array['accounts', 'categories', 'transactions',
                           'savings_goals', 'bank_notifications']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists acceso_usuario_unico on %I', t);
    execute format('create policy acceso_usuario_unico on %I
                      for all to anon, authenticated
                      using (true) with check (true)', t);
  end loop;
end;
$$;


-- ═══════════════════════════════════════════════════════════════
-- Permisos
-- ═══════════════════════════════════════════════════════════════
grant select, insert, update, delete
  on accounts, categories, transactions, savings_goals, bank_notifications
  to anon, authenticated;

grant select
  on v_saldos, v_tarjetas, v_flujo_mensual, v_gasto_por_categoria, v_metas
  to anon, authenticated;


-- ═══════════════════════════════════════════════════════════════
-- Realtime
--
-- Es lo que hace que pagar algo en la calle mueva la pantalla del celular sin
-- tocarla: entra la notificación, el webhook la registra y la app se entera
-- sola. El bloque tolera que ya esté publicada y que la publicación no exista.
-- ═══════════════════════════════════════════════════════════════
do $$
begin
  alter publication supabase_realtime add table transactions;
exception
  when duplicate_object or undefined_object then null;
end;
$$;

do $$
begin
  alter publication supabase_realtime add table accounts;
exception
  when duplicate_object or undefined_object then null;
end;
$$;
