import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_MIGRATIONS_DIR = path.resolve(
  __dirname,
  "../../migrations",
);

export interface MigrationClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
  release(): void;
}

export interface MigrationPool {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
  connect(): Promise<MigrationClient>;
  end(): Promise<void>;
}

/** Ensures schema_migrations exists and returns filenames already applied. */
async function ensureAndGetAppliedMigrations(
  pool: MigrationPool,
): Promise<Set<string>> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const result = await pool.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations ORDER BY filename ASC",
  );

  return new Set(result.rows.map((row) => row.filename));
}

/** Applies one migration file inside a single database transaction. */
async function applyMigrationFile(
  pool: MigrationPool,
  migrationsDir: string,
  filename: string,
): Promise<void> {
  const sql = await readFile(path.join(migrationsDir, filename), "utf8");
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query(
      "INSERT INTO schema_migrations (filename) VALUES ($1)",
      [filename],
    );
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original migration failure if rollback also fails.
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Runs all pending .sql migrations from migrationsDir in alphabetical order. */
export async function runMigrations(
  pool: MigrationPool,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<{ applied: string[]; skipped: string[] }> {
  const appliedSet = await ensureAndGetAppliedMigrations(pool);
  const entries = await readdir(migrationsDir, { withFileTypes: true });

  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of sqlFiles) {
    if (appliedSet.has(filename)) {
      console.log(`Skipping already applied migration: ${filename}`);
      skipped.push(filename);
      continue;
    }

    console.log(`Applying migration: ${filename}`);
    await applyMigrationFile(pool, migrationsDir, filename);
    console.log(`Applied migration: ${filename}`);
    applied.push(filename);
  }

  if (applied.length === 0) {
    console.log("Database is up to date. No pending migrations.");
  }

  return { applied, skipped };
}

function isExecutedDirectly(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }
  const resolvedEntry = path.resolve(entryPath);
  if (process.platform === "win32") {
    return resolvedEntry.toLowerCase() === __filename.toLowerCase();
  }
  return resolvedEntry === __filename;
}

async function main(): Promise<void> {
  const { pool } = await import("../db.js");

  try {
    await runMigrations(pool);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unknown migration error";
    console.error("Migration failed:", message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (isExecutedDirectly()) {
  void main();
}
