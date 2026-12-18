import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_MIGRATIONS_DIR,
  runMigrations,
  type MigrationClient,
  type MigrationPool,
} from "../src/scripts/migrate.js";

interface RecordedQuery {
  clientId: number | "pool";
  sql: string;
  params?: unknown[];
}

function createMockPool(options?: {
  failOnSql?: string;
  initiallyApplied?: string[];
}): {
  pool: MigrationPool;
  queries: RecordedQuery[];
  appliedFilenames: string[];
  releasedClientIds: number[];
  clientCount: () => number;
} {
  const queries: RecordedQuery[] = [];
  const appliedFilenames: string[] = [...(options?.initiallyApplied ?? [])];
  const releasedClientIds: number[] = [];
  let nextClientId = 1;

  const pool: MigrationPool = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<{ rows: T[] }> {
      queries.push({ clientId: "pool", sql, params });
      if (sql.includes("SELECT filename FROM schema_migrations")) {
        const rows = appliedFilenames.map((filename) => ({
          filename,
        })) as unknown as T[];
        return { rows };
      }
      return { rows: [] };
    },

    async connect(): Promise<MigrationClient> {
      const clientId = nextClientId++;
      let stagedFilename: string | null = null;
      let inTx = false;

      return {
        async query<T extends Record<string, unknown> = Record<string, unknown>>(
          sql: string,
          params?: unknown[],
        ): Promise<{ rows: T[] }> {
          queries.push({ clientId, sql, params });

          if (sql === "BEGIN") {
            inTx = true;
            return { rows: [] };
          }
          if (sql === "COMMIT") {
            if (inTx && stagedFilename !== null) {
              appliedFilenames.push(stagedFilename);
            }
            stagedFilename = null;
            inTx = false;
            return { rows: [] };
          }
          if (sql === "ROLLBACK") {
            stagedFilename = null;
            inTx = false;
            return { rows: [] };
          }
          if (sql.startsWith("INSERT INTO schema_migrations")) {
            assert.ok(Array.isArray(params) && params.length === 1);
            stagedFilename = String(params[0]);
            return { rows: [] };
          }
          if (options?.failOnSql && sql.includes(options.failOnSql)) {
            throw new Error("Simulated SQL failure");
          }
          return { rows: [] };
        },

        release(): void {
          releasedClientIds.push(clientId);
        },
      };
    },

    async end(): Promise<void> {},
  };

  return {
    pool,
    queries,
    appliedFilenames,
    releasedClientIds,
    clientCount: () => nextClientId - 1,
  };
}

describe("runMigrations", () => {
  it("resolves DEFAULT_MIGRATIONS_DIR to the project migrations folder", () => {
    assert.equal(path.basename(DEFAULT_MIGRATIONS_DIR), "migrations");
  });

  it("applies .sql files in alphabetical order inside transactions and skips already applied ones", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "linksnap-mig-"));
    try {
      await writeFile(path.join(tempDir, "002_second.sql"), "SELECT 2;", "utf8");
      await writeFile(path.join(tempDir, "001_first.sql"), "SELECT 1;", "utf8");
      await writeFile(path.join(tempDir, "README.txt"), "ignore me", "utf8");

      const mock = createMockPool();

      const firstRun = await runMigrations(mock.pool, tempDir);
      assert.deepEqual(firstRun.applied, ["001_first.sql", "002_second.sql"]);
      assert.deepEqual(firstRun.skipped, []);
      assert.deepEqual(mock.appliedFilenames, [
        "001_first.sql",
        "002_second.sql",
      ]);
      assert.deepEqual(mock.releasedClientIds, [1, 2]);

      const client1Queries = mock.queries.filter((q) => q.clientId === 1);
      assert.deepEqual(
        client1Queries.map((q) => q.sql),
        [
          "BEGIN",
          "SELECT 1;",
          "INSERT INTO schema_migrations (filename) VALUES ($1)",
          "COMMIT",
        ],
      );
      assert.deepEqual(client1Queries[2].params, ["001_first.sql"]);

      const client2Queries = mock.queries.filter((q) => q.clientId === 2);
      assert.deepEqual(
        client2Queries.map((q) => q.sql),
        [
          "BEGIN",
          "SELECT 2;",
          "INSERT INTO schema_migrations (filename) VALUES ($1)",
          "COMMIT",
        ],
      );
      assert.deepEqual(client2Queries[2].params, ["002_second.sql"]);

      const secondRun = await runMigrations(mock.pool, tempDir);
      assert.deepEqual(secondRun.applied, []);
      assert.deepEqual(secondRun.skipped, ["001_first.sql", "002_second.sql"]);
      assert.equal(mock.clientCount(), 2);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rolls back, releases the client, and stops on migration failure", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "linksnap-mig-fail-"));
    try {
      await writeFile(path.join(tempDir, "001_ok.sql"), "SELECT 1;", "utf8");
      await writeFile(path.join(tempDir, "002_bad.sql"), "BAD SQL;", "utf8");
      await writeFile(path.join(tempDir, "003_never.sql"), "SELECT 3;", "utf8");

      const mock = createMockPool({ failOnSql: "BAD SQL;" });

      await assert.rejects(
        () => runMigrations(mock.pool, tempDir),
        /Simulated SQL failure/,
      );

      assert.deepEqual(mock.appliedFilenames, ["001_ok.sql"]);
      assert.deepEqual(mock.releasedClientIds, [1, 2]);
      assert.equal(mock.clientCount(), 2);

      const client2Queries = mock.queries.filter((q) => q.clientId === 2);
      assert.deepEqual(
        client2Queries.map((q) => q.sql),
        ["BEGIN", "BAD SQL;", "ROLLBACK"],
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
