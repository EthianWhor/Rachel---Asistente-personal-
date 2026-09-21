-- ═══════════════════════════════════════════════════════════════
-- Rachel · 0001_schema.sql
-- Esquema base: configuración, contextos, horarios fijos, tareas,
-- agenda, recordatorios y memoria conversacional.
--
-- Convenciones:
--   · Todo instante se guarda en timestamptz (UTC). La conversión a
--     la zona de Ethian ocurre solo al presentar. Ver 0002_views.sql.
--   · Los estados son text + CHECK en vez de ENUM: alterar un ENUM
--     en Postgres exige migración, un CHECK no.
-- ═══════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;


-- ─────────────────────────────────────────────────────────────
-- settings · fila única de configuración
-- El truco de `id boolean primary key default true` + CHECK obliga
-- a que exista como máximo una fila.
-- ─────────────────────────────────────────────────────────────
create table if not exists settings (
  id                  boolean     primary key default true,
  nombre              text        not null default 'Ethian',
  timezone            text        not null default 'America/Bogota',
  telegram_chat_id    bigint,
  hora_resumen_diario time        not null default '07:00',
  horas_max_por_dia   int         not null default 8
                        check (horas_max_por_dia between 1 and 24),
  hora_despertar      time        not null default '06:00',
  hora_dormir         time        not null default '23:00',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint settings_fila_unica  check (id),
  constraint settings_dia_valido  check (hora_dormir > hora_despertar)
);

insert into settings (id) values (true) on conflict (id) do nothing;


-- ─────────────────────────────────────────────────────────────
-- contexts · las tres vidas de Ethian
-- ─────────────────────────────────────────────────────────────
create table if not exists contexts (
  id         uuid        primary key default gen_random_uuid(),
  nombre     text        not null unique,
  tipo       text        not null check (tipo in ('estudio', 'trabajo')),
  color      text        not null default '#7B2FF7'
               check (color ~ '^#[0-9A-Fa-f]{6}$'),
  activo     boolean     not null default true,
  created_at timestamptz not null default now()
);


-- ─────────────────────────────────────────────────────────────
-- fixed_blocks · horarios recurrentes (clases y turnos)
-- Es el suelo sobre el que el planificador NO puede pisar.
-- dia_semana sigue la convención de Postgres: 0 = domingo.
-- ─────────────────────────────────────────────────────────────
create table if not exists fixed_blocks (
  id           uuid        primary key default gen_random_uuid(),
  context_id   uuid        not null references contexts(id) on delete cascade,
  titulo       text        not null,
  dia_semana   smallint    not null check (dia_semana between 0 and 6),
  hora_inicio  time        not null,
  hora_fin     time        not null,
  valido_desde date        not null default current_date,
  valido_hasta date,
  created_at   timestamptz not null default now(),

  constraint fixed_blocks_horario  check (hora_fin > hora_inicio),
  constraint fixed_blocks_vigencia check (valido_hasta is null
                                          or valido_hasta >= valido_desde)
);

create index if not exists fixed_blocks_dia_idx on fixed_blocks (dia_semana);


-- ─────────────────────────────────────────────────────────────
-- tasks · todo lo que Ethian debe hacer
-- peso_nota se guarda 0..1 (0.30 = 30% de la nota). Es null en
-- las tareas de trabajo, donde el concepto no aplica.
-- ─────────────────────────────────────────────────────────────
create table if not exists tasks (
  id                    uuid        primary key default gen_random_uuid(),
  context_id            uuid        references contexts(id) on delete set null,
  parent_id             uuid        references tasks(id)    on delete cascade,
  titulo                text        not null,
  descripcion           text,
  tipo                  text        not null default 'tarea'
                          check (tipo in ('tarea', 'proyecto', 'entrega', 'reunion')),
  fecha_limite          timestamptz,
  duracion_estimada_min int         not null default 60
                          check (duracion_estimada_min > 0),
  progreso_min          int         not null default 0
                          check (progreso_min >= 0),
  prioridad             smallint    not null default 3
                          check (prioridad between 1 and 5),
  peso_nota             numeric(4,3)
                          check (peso_nota is null
                                 or peso_nota between 0 and 1),
  estado                text        not null default 'pendiente'
                          check (estado in ('pendiente', 'en_progreso',
                                            'hecha', 'cancelada')),
  completada_en         timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint tasks_sin_autopadre check (parent_id is null or parent_id <> id)
);

create index if not exists tasks_pendientes_idx
  on tasks (estado, fecha_limite) where estado in ('pendiente', 'en_progreso');
create index if not exists tasks_context_idx on tasks (context_id);
create index if not exists tasks_parent_idx  on tasks (parent_id);


-- ─────────────────────────────────────────────────────────────
-- scheduled_blocks · lo que Rachel coloca en el calendario
-- Nacen como 'sugerido'. Solo los 'confirmado' generan recordatorios.
-- ─────────────────────────────────────────────────────────────
create table if not exists scheduled_blocks (
  id           uuid        primary key default gen_random_uuid(),
  task_id      uuid        not null references tasks(id) on delete cascade,
  inicio       timestamptz not null,
  fin          timestamptz not null,
  estado       text        not null default 'sugerido'
                 check (estado in ('sugerido', 'confirmado', 'cumplido', 'omitido')),
  generado_por text        not null default 'rachel'
                 check (generado_por in ('rachel', 'manual')),
  created_at   timestamptz not null default now(),

  constraint scheduled_blocks_rango check (fin > inicio)
);

create index if not exists scheduled_blocks_inicio_idx on scheduled_blocks (inicio);
create index if not exists scheduled_blocks_vivos_idx
  on scheduled_blocks (estado, inicio) where estado in ('sugerido', 'confirmado');
create index if not exists scheduled_blocks_task_idx on scheduled_blocks (task_id);


-- ─────────────────────────────────────────────────────────────
-- reminders · cola de salida hacia Telegram
-- Los índices únicos parciales hacen la generación idempotente:
-- volver a planificar no duplica avisos.
-- ─────────────────────────────────────────────────────────────
create table if not exists reminders (
  id                 uuid        primary key default gen_random_uuid(),
  task_id            uuid        references tasks(id)            on delete cascade,
  scheduled_block_id uuid        references scheduled_blocks(id) on delete cascade,
  tipo               text        not null default 'bloque'
                       check (tipo in ('resumen_diario', 'bloque',
                                       'deadline_24h', 'deadline_2h', 'sobrecarga')),
  enviar_en          timestamptz not null,
  canal              text        not null default 'telegram'
                       check (canal in ('telegram')),
  mensaje            text        not null,
  estado             text        not null default 'pendiente'
                       check (estado in ('pendiente', 'enviado', 'fallido')),
  intentos           int         not null default 0,
  error              text,
  enviado_en         timestamptz,
  created_at         timestamptz not null default now()
);

create index if not exists reminders_cola_idx
  on reminders (enviar_en) where estado = 'pendiente';

create unique index if not exists reminders_unico_por_bloque
  on reminders (scheduled_block_id, tipo) where scheduled_block_id is not null;

create unique index if not exists reminders_unico_por_tarea
  on reminders (task_id, tipo) where scheduled_block_id is null and task_id is not null;


-- ─────────────────────────────────────────────────────────────
-- conversations · memoria de Rachel (web y Telegram comparten hilo)
-- ─────────────────────────────────────────────────────────────
create table if not exists conversations (
  id         uuid        primary key default gen_random_uuid(),
  rol        text        not null check (rol in ('user', 'assistant')),
  contenido  text        not null,
  origen     text        not null default 'web' check (origen in ('web', 'telegram')),
  created_at timestamptz not null default now()
);

create index if not exists conversations_recientes_idx
  on conversations (created_at desc);


-- ═══════════════════════════════════════════════════════════════
-- Triggers
-- ═══════════════════════════════════════════════════════════════

create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists tasks_updated_at on tasks;
create trigger tasks_updated_at
  before update on tasks
  for each row execute function set_updated_at();

drop trigger if exists settings_updated_at on settings;
create trigger settings_updated_at
  before update on settings
  for each row execute function set_updated_at();


-- Marcar/desmarcar la fecha de completado automáticamente, para que
-- ninguna ruta (web, Telegram, SQL a mano) pueda olvidarse de hacerlo.
create or replace function tasks_sincronizar_completada() returns trigger
language plpgsql as $$
begin
  if new.estado = 'hecha' and old.estado is distinct from 'hecha' then
    new.completada_en := now();
    new.progreso_min  := greatest(new.progreso_min, new.duracion_estimada_min);
  elsif new.estado <> 'hecha' then
    new.completada_en := null;
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_completada on tasks;
create trigger tasks_completada
  before update on tasks
  for each row execute function tasks_sincronizar_completada();


-- ═══════════════════════════════════════════════════════════════
-- Row Level Security
--
-- MODO USUARIO ÚNICO: RLS queda ACTIVADO en todas las tablas, pero
-- con políticas que permiten al rol `anon`. Es una decisión
-- consciente para este taller — ver la nota de seguridad al final
-- de docs/SETUP.md y la Fase 9 del plan para cerrarlo con Auth.
--
-- Se deja RLS activado (en vez de desactivado) para que el paso a
-- multiusuario sea cambiar `using (true)` por
-- `using (auth.uid() = owner_id)` y nada más.
-- ═══════════════════════════════════════════════════════════════
do $$
declare
  t text;
begin
  foreach t in array array['settings', 'contexts', 'fixed_blocks', 'tasks',
                           'scheduled_blocks', 'reminders', 'conversations']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists acceso_usuario_unico on %I', t);
    execute format(
      'create policy acceso_usuario_unico on %I
         for all to anon, authenticated
         using (true) with check (true)', t);
  end loop;
end;
$$;
