import type Database from 'better-sqlite3'
import { projectPathIdentity } from './project-identity'

// Simple versioned migration queue kept in code (no external tooling).
// Each migration runs once inside a transaction and is recorded in
// schema_migrations; later versions append to MIGRATIONS, never rewrite.

export interface Migration {
  version: number
  up: (db: Database.Database) => void
}

export const MIGRATIONS: readonly Migration[] = [
  {
    // Historical schema (Stage 2): the tree entity was misnamed `tasks` here;
    // version 2 renames it to `chats`. Kept byte-stable so databases created
    // by earlier builds migrate cleanly (append, never rewrite).
    version: 1,
    up: (db) => {
      db.exec(`
        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE,
          runtime_label TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'idle',
          created_at TEXT NOT NULL,
          UNIQUE (project_id, name)
        );

        CREATE TABLE app_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `)
    },
  },
  {
    // Stage 4: the tree entity is the chat (spec Data/API). The old `tasks`
    // table becomes `chats` without the dropped `status` column; rows are
    // carried over and the old table is dropped. The selection key is renamed
    // as well and the old key is always cleaned up. Literal key names on
    // purpose: migrations must keep working even if APP_STATE_KEY changes.
    version: 2,
    up: (db) => {
      db.exec(`
        CREATE TABLE chats (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (project_id, name)
        );

        INSERT INTO chats (id, project_id, name, created_at)
          SELECT id, project_id, name, created_at FROM tasks;

        DROP TABLE tasks;

        INSERT INTO app_state (key, value)
          SELECT 'selection.chatId', value FROM app_state
          WHERE key = 'selection.taskId'
            AND NOT EXISTS (SELECT 1 FROM app_state WHERE key = 'selection.chatId');

        DELETE FROM app_state WHERE key = 'selection.taskId';
      `)
    },
  },
  {
    // Stage 4 acceptance: a chat name is a shell-derived display label and may
    // repeat within one project (spec Business rules; identity is the id).
    // SQLite cannot drop a UNIQUE constraint, so the table is rebuilt without
    // UNIQUE (project_id, name); rows are carried over unchanged (append,
    // never rewrite).
    version: 3,
    up: (db) => {
      db.exec(`
        CREATE TABLE chats_renamed (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        INSERT INTO chats_renamed (id, project_id, name, created_at)
          SELECT id, project_id, name, created_at FROM chats;

        DROP TABLE chats;

        ALTER TABLE chats_renamed RENAME TO chats;
      `)
    },
  },
  {
    version: 4,
    up: (db) => {
      db.exec(`
        CREATE TABLE actions (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          title TEXT NOT NULL,
          icon TEXT,
          command TEXT NOT NULL,
          cwd TEXT,
          run_mode TEXT NOT NULL CHECK (run_mode IN ('background', 'new-terminal')),
          confirm INTEGER NOT NULL CHECK (confirm IN (0, 1)),
          sort_order INTEGER NOT NULL,
          CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
        );
        CREATE INDEX actions_order ON actions (sort_order, title);
      `)
    },
  },
  {
    // Bottom auxiliary terminal (Stage 2): run_mode gains 'bottom-terminal'
    // (spec Business rules). SQLite cannot alter a CHECK constraint, so the
    // table is rebuilt with the widened one; rows are carried over unchanged
    // (append, never rewrite — the migration that created `actions` stays).
    version: 5,
    up: (db) => {
      db.exec(`
        CREATE TABLE actions_new (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          title TEXT NOT NULL,
          icon TEXT,
          command TEXT NOT NULL,
          cwd TEXT,
          run_mode TEXT NOT NULL CHECK (run_mode IN ('background', 'new-terminal', 'bottom-terminal')),
          confirm INTEGER NOT NULL CHECK (confirm IN (0, 1)),
          sort_order INTEGER NOT NULL,
          CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
        );

        INSERT INTO actions_new (id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order)
          SELECT id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order
          FROM actions;

        DROP TABLE actions;

        ALTER TABLE actions_new RENAME TO actions;
        CREATE INDEX actions_order ON actions (sort_order, title);
      `)
    },
  },
  {
    version: 6,
    up: (db) => {
      db.exec(`
        ALTER TABLE chats ADD COLUMN task_ref TEXT CHECK (length(trim(task_ref)) > 0);
        ALTER TABLE chats ADD COLUMN agent_name TEXT CHECK (length(trim(agent_name)) > 0);
      `)
    },
  },
  {
    version: 7,
    up: (db) => {
      db.exec(`
        CREATE TABLE dictation_dictionary (
          id TEXT PRIMARY KEY,
          term TEXT NOT NULL COLLATE NOCASE,
          aliases TEXT NOT NULL DEFAULT '[]',
          description TEXT,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
        );

        CREATE UNIQUE INDEX uq_dictation_dictionary_global ON dictation_dictionary(term) WHERE scope = 'global';
        CREATE UNIQUE INDEX uq_dictation_dictionary_project ON dictation_dictionary(project_id, term) WHERE scope = 'project';
        CREATE INDEX idx_dictation_dictionary_lookup ON dictation_dictionary(scope, project_id, enabled);
      `)
    },
  },
  {
    // Stored already-normalized identity. Not COLLATE NOCASE: WSL paths in
    // this column must keep Linux component case. Triggers enforce non-null
    // values after backfill without rebuilding the referenced projects table.
    version: 8,
    up: (db) => {
      const rows = db.prepare('SELECT id, path FROM projects').all() as Array<{
        id: string
        path: string
      }>
      const assignments: Array<{ id: string; identity: string }> = []
      const seen = new Map<string, { id: string; path: string }>()
      for (const row of rows) {
        let identity: string
        try {
          identity = projectPathIdentity(row.path, process.platform)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(
            `Cannot derive a project identity for ${row.id} (${row.path}): ${reason} ` +
              'No project, chat, or setting was changed.',
          )
        }
        const previous = seen.get(identity)
        if (previous !== undefined) {
          throw new Error(
            `Project identity collision for ${JSON.stringify(identity)}: ` +
              `${previous.id} (${previous.path}) and ${row.id} (${row.path}) are the same directory. ` +
              'No project, chat, or setting was changed. Resolve the duplicate outside this migration.',
          )
        }
        seen.set(identity, row)
        assignments.push({ id: row.id, identity })
      }

      db.exec('ALTER TABLE projects ADD COLUMN path_identity TEXT')
      const update = db.prepare('UPDATE projects SET path_identity = ? WHERE id = ?')
      for (const assignment of assignments) update.run(assignment.identity, assignment.id)
      db.exec(`
        CREATE UNIQUE INDEX uq_projects_path_identity ON projects (path_identity);
        CREATE TRIGGER projects_require_identity_insert BEFORE INSERT ON projects
        WHEN NEW.path_identity IS NULL BEGIN
          SELECT RAISE(ABORT, 'NOT NULL constraint failed: projects.path_identity');
        END;
        CREATE TRIGGER projects_require_identity_update BEFORE UPDATE OF path_identity ON projects
        WHEN NEW.path_identity IS NULL BEGIN
          SELECT RAISE(ABORT, 'NOT NULL constraint failed: projects.path_identity');
        END;
      `)
    },
  },
  {
    // Action groups (card NEKODE-174, docs/features/action-groups/spec.md):
    // an optional group name per action. Additive column, no rewrite; every
    // existing row stays ungrouped.
    version: 9,
    up: (db) => {
      db.exec(`
        ALTER TABLE actions ADD COLUMN group_name TEXT
          CHECK (group_name IS NULL OR length(trim(group_name)) > 0);
      `)
    },
  },
  {
    // Current-terminal delivery (NEKODE-183,
    // docs/features/center-layout-tabs-actions/spec.md): run_mode gains
    // 'current-terminal'. SQLite cannot alter a CHECK constraint, so the table
    // is rebuilt with the widened one; rows are carried over unchanged and
    // group_name from migration 9 is preserved.
    version: 10,
    up: (db) => {
      db.exec(`
        CREATE TABLE actions_new (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          title TEXT NOT NULL,
          icon TEXT,
          command TEXT NOT NULL,
          cwd TEXT,
          run_mode TEXT NOT NULL CHECK (run_mode IN ('background', 'new-terminal', 'bottom-terminal', 'current-terminal')),
          confirm INTEGER NOT NULL CHECK (confirm IN (0, 1)),
          sort_order INTEGER NOT NULL,
          group_name TEXT CHECK (group_name IS NULL OR length(trim(group_name)) > 0),
          CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
        );

        INSERT INTO actions_new (id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order, group_name)
          SELECT id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order, group_name
          FROM actions;

        DROP TABLE actions;

        ALTER TABLE actions_new RENAME TO actions;
        CREATE INDEX actions_order ON actions (sort_order, title);
      `)
    },
  },
  {
    // Modal actions reuse the existing action table and its ordering index.
    version: 11,
    up: (db) => {
      db.exec(`
        CREATE TABLE actions_new (
          id TEXT PRIMARY KEY,
          project_id TEXT REFERENCES projects (id) ON DELETE CASCADE,
          scope TEXT NOT NULL CHECK (scope IN ('global', 'project')),
          title TEXT NOT NULL,
          icon TEXT,
          command TEXT NOT NULL,
          cwd TEXT,
          run_mode TEXT NOT NULL CHECK (run_mode IN ('background', 'new-terminal', 'bottom-terminal', 'current-terminal', 'modal')),
          confirm INTEGER NOT NULL CHECK (confirm IN (0, 1)),
          sort_order INTEGER NOT NULL,
          group_name TEXT CHECK (group_name IS NULL OR length(trim(group_name)) > 0),
          CHECK ((scope = 'global' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
        );

        INSERT INTO actions_new (id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order, group_name)
          SELECT id, project_id, scope, title, icon, command, cwd, run_mode, confirm, sort_order, group_name
          FROM actions;

        DROP TABLE actions;

        ALTER TABLE actions_new RENAME TO actions;
        CREATE INDEX actions_order ON actions (sort_order, title);
      `)
    },
  },
  {
    // Session titles (NEKODE-215): optional user-given session name. Existing
    // rows keep NULL, so no stored chat is renamed by the migration.
    version: 12,
    up: (db) => {
      db.exec(`
        ALTER TABLE chats ADD COLUMN custom_name TEXT CHECK (custom_name IS NULL OR length(trim(custom_name)) > 0);
      `)
    },
  },
  {
    // Project actions file (NEKODE-227): per-action trust for actions read
    // from `.nekode/actions.json`, keyed by the file action id and the digest
    // of its executable fields. The actions table does not change.
    version: 13,
    up: (db) => {
      db.exec(`
        CREATE TABLE action_trust (
          project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
          action_id TEXT NOT NULL,
          digest TEXT NOT NULL,
          trusted_at TEXT NOT NULL,
          PRIMARY KEY (project_id, action_id)
        );
      `)
    },
  },
  {
    // Hidden sessions (NEKODE-264): a chat set aside in the Sessions list.
    // Existing chats stay visible.
    version: 14,
    up: (db) => {
      db.exec(`
        ALTER TABLE chats ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1));
      `)
    },
  },
]

export function assertValidMigrations(migrations: readonly Migration[]): void {
  let prevVersion = 0
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= prevVersion) {
      throw new Error(
        `Invalid migration sequence: version ${migration.version} is not strictly greater than previous version ${prevVersion}.`,
      )
    }
    prevVersion = migration.version
  }
}

// Assert at startup that the built-in MIGRATIONS queue is unique and strictly ascending.
assertValidMigrations(MIGRATIONS)

export function runMigrations(
  db: Database.Database,
  migrations: readonly Migration[] = MIGRATIONS,
): number {
  assertValidMigrations(migrations)

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `)

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{
    version: number
  }>
  const maxSupportedVersion = migrations.length > 0 ? migrations[migrations.length - 1].version : 0
  const knownVersions = new Set(migrations.map((m) => m.version))

  for (const row of appliedRows) {
    if (!knownVersions.has(row.version) || row.version > maxSupportedVersion) {
      throw new Error(
        `Database was created by a newer version (schema version ${row.version} is not supported; latest supported is ${maxSupportedVersion}).`,
      )
    }
  }

  const applied = new Set(appliedRows.map((row) => row.version))
  // Reject a hole or a missing first version before any pending up() runs.
  const sortedApplied = [...applied].sort((left, right) => left - right)
  for (let index = 0; index < sortedApplied.length; index++) {
    if (sortedApplied[index] !== migrations[index]?.version) {
      const appliedList = sortedApplied.join(', ')
      const migrationList = migrations.map((migration) => migration.version).join(', ')
      throw new Error(
        `Applied versions [${appliedList}] are not a prefix of the migration list ` +
          `[${migrationList}].`,
      )
    }
  }

  for (const migration of migrations) {
    if (applied.has(migration.version)) {
      continue
    }
    const applyMigration = db.transaction(() => {
      migration.up(db)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      )
    })
    applyMigration()
  }

  const current = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as
    | { version: number | null }
    | undefined
  return current?.version ?? 0
}
