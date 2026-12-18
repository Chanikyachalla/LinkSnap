import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import type express from "express";
import { createApp } from "../src/app.js";
import { pool } from "../src/db.js";
import { signAuthToken } from "../src/services/authService.js";
import {
  MAX_LINKS_PER_USER,
  MAX_URL_LENGTH,
  createLink,
  deleteLink,
  listLinks,
  updateLink,
  type LinksClient,
  type LinksPool,
} from "../src/services/links.js";
import { HttpError } from "../src/utils/errors.js";

interface StoredLink {
  id: string;
  user_id: string;
  slug: string;
  url: string;
  title: string | null;
  is_public: boolean;
  created_at: string;
  updated_at: string;
}

function createInMemoryLinksDb(userIds: string[] = ["1", "2"]): {
  pool: LinksPool;
  links: StoredLink[];
} {
  const users = new Set(userIds);
  const links: StoredLink[] = [];
  let nextLinkId = 1;
  const userLocks = new Map<string, Promise<void>>();

  async function acquireUserLock(userId: string): Promise<() => void> {
    while (userLocks.has(userId)) {
      await userLocks.get(userId);
    }
    let releaseLock!: () => void;
    const lockPromise = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    userLocks.set(userId, lockPromise);
    return () => {
      userLocks.delete(userId);
      releaseLock();
    };
  }

  async function executeQuery<T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
    txState?: {
      insertedIds: string[];
      unlockUser?: () => void;
    },
  ): Promise<{ rows: T[] }> {
    if (sql === "BEGIN") {
      if (txState) {
        txState.insertedIds = [];
      }
      return { rows: [] };
    }

    if (sql === "COMMIT") {
      if (txState) {
        txState.insertedIds = [];
        txState.unlockUser?.();
        txState.unlockUser = undefined;
      }
      return { rows: [] };
    }

    if (sql === "ROLLBACK") {
      if (txState) {
        for (const id of txState.insertedIds) {
          const idx = links.findIndex((l) => l.id === id);
          if (idx !== -1) links.splice(idx, 1);
        }
        txState.insertedIds = [];
        txState.unlockUser?.();
        txState.unlockUser = undefined;
      }
      return { rows: [] };
    }

    if (sql.includes("SELECT id FROM users WHERE id = $1 FOR UPDATE")) {
      const userId = String(params[0]);
      if (txState && !txState.unlockUser) {
        txState.unlockUser = await acquireUserLock(userId);
      }
      if (!users.has(userId)) {
        return { rows: [] };
      }
      return { rows: [{ id: userId } as unknown as T] };
    }

    if (sql.includes("SELECT COUNT(*)::int AS count FROM links WHERE user_id = $1")) {
      const userId = String(params[0]);
      // Yield a microtask so concurrent callers contend on the row lock if unlocked.
      await Promise.resolve();
      const count = links.filter((l) => l.user_id === userId).length;
      return { rows: [{ count } as unknown as T] };
    }

    if (sql.includes("INSERT INTO links")) {
      const userId = String(params[0]);
      const slug = String(params[1]);
      const url = String(params[2]);
      const title = params[3] === null ? null : String(params[3]);

      if (links.some((l) => l.user_id === userId && l.slug === slug)) {
        const err = new Error("duplicate key") as Error & { code?: string };
        err.code = "23505";
        throw err;
      }

      const now = new Date().toISOString();
      const created: StoredLink = {
        id: String(nextLinkId++),
        user_id: userId,
        slug,
        url,
        title,
        is_public: true,
        created_at: now,
        updated_at: now,
      };
      links.push(created);
      txState?.insertedIds.push(created.id);
      return { rows: [{ ...created } as unknown as T] };
    }

    if (sql.includes("FROM links") && sql.includes("WHERE user_id = $1")) {
      const userId = String(params[0]);
      const matching = links
        .filter((l) => l.user_id === userId)
        .sort((a, b) => Number(b.id) - Number(a.id));
      return { rows: matching.map((l) => ({ ...l })) as unknown as T[] };
    }

    if (sql.startsWith("UPDATE links")) {
      const userId = String(params[params.length - 1]);
      const id = String(params[params.length - 2]);
      const row = links.find((l) => l.id === id && l.user_id === userId);
      if (!row) {
        return { rows: [] };
      }

      const setClause = sql.slice(
        sql.indexOf("SET ") + 4,
        sql.indexOf("WHERE "),
      );
      const assignments = setClause.split(",").map((s) => s.trim());
      const next = { ...row, updated_at: new Date().toISOString() };

      for (const assignment of assignments) {
        const match = assignment.match(/^(\w+)\s*=\s*\$(\d+)$/);
        if (!match) continue;
        const col = match[1];
        const idx = Number(match[2]) - 1;
        const value = params[idx];
        if (col === "url") next.url = String(value);
        if (col === "slug") next.slug = String(value);
        if (col === "title") next.title = value === null ? null : String(value);
        if (col === "is_public") next.is_public = Boolean(value);
      }

      if (
        links.some(
          (l) =>
            l.id !== row.id &&
            l.user_id === userId &&
            l.slug === next.slug,
        )
      ) {
        const err = new Error("duplicate key") as Error & { code?: string };
        err.code = "23505";
        throw err;
      }

      Object.assign(row, next);
      return { rows: [{ ...row } as unknown as T] };
    }

    if (sql.startsWith("DELETE FROM links")) {
      const id = String(params[0]);
      const userId = String(params[1]);
      const index = links.findIndex((l) => l.id === id && l.user_id === userId);
      if (index === -1) {
        return { rows: [] };
      }
      const [removed] = links.splice(index, 1);
      return { rows: [{ id: removed.id } as unknown as T] };
    }

    return { rows: [] };
  }

  const dbPool: LinksPool = {
    query: (sql, params) => executeQuery(sql, params),
    async connect(): Promise<LinksClient> {
      const txState: { insertedIds: string[]; unlockUser?: () => void } = {
        insertedIds: [],
      };
      return {
        query: (sql, params) => executeQuery(sql, params, txState),
        release() {
          txState.unlockUser?.();
          txState.unlockUser = undefined;
        },
      };
    },
  };

  return { pool: dbPool, links };
}

async function withServer(
  app: express.Express,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = await new Promise<ReturnType<express.Express["listen"]>>(
    (resolve) => {
      const s = app.listen(0, () => resolve(s));
    },
  );
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

describe("linksService", () => {
  it("creates a link with a custom slug and rejects missing or invalid slugs", async () => {
    const { pool: db } = createInMemoryLinksDb(["1"]);

    const created = await createLink(
      "1",
      { url: "https://github.com/alice", slug: "github", title: "GitHub" },
      db,
    );
    assert.equal(created.userId, "1");
    assert.equal(created.slug, "github");
    assert.equal(created.url, "https://github.com/alice");
    assert.equal(created.title, "GitHub");
    assert.equal(created.isPublic, true);

    await assert.rejects(
      () => createLink("1", { url: "https://example.com" }, db),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );

    for (const badSlug of ["", "GitHub", "my_slug", "bad slug", "a".repeat(31), "a/b"]) {
      await assert.rejects(
        () =>
          createLink(
            "1",
            { url: "https://example.com", slug: badSlug },
            db,
          ),
        (err: unknown) => err instanceof HttpError && err.status === 400,
      );
    }
  });

  it("rejects unsupported URL protocols and URLs longer than 2000 characters", async () => {
    const { pool: db } = createInMemoryLinksDb(["1"]);

    for (const badUrl of [
      "javascript:alert(1)",
      "ftp://example.com/file",
      "data:text/html,hi",
      "not-a-url",
      `https://example.com/${"a".repeat(MAX_URL_LENGTH)}`,
    ]) {
      await assert.rejects(
        () => createLink("1", { url: badUrl, slug: "test" }, db),
        (err: unknown) => err instanceof HttpError && err.status === 400,
      );
    }

    const okHttp = await createLink(
      "1",
      { url: "http://example.com/path", slug: "http-ok" },
      db,
    );
    assert.equal(okHttp.url, "http://example.com/path");
  });

  it("rejects duplicate slugs for the same user (409) but allows them for different users", async () => {
    const { pool: db } = createInMemoryLinksDb(["1", "2"]);

    await createLink("1", { url: "https://github.com/u1", slug: "github" }, db);

    await assert.rejects(
      () =>
        createLink("1", { url: "https://github.com/u1-alt", slug: "github" }, db),
      (err: unknown) => err instanceof HttpError && err.status === 409,
    );

    const user2Link = await createLink(
      "2",
      { url: "https://github.com/u2", slug: "github" },
      db,
    );
    assert.equal(user2Link.userId, "2");
    assert.equal(user2Link.slug, "github");
  });

  it("isolates list, update, and delete by authenticated user and returns 404 for another user's link", async () => {
    const { pool: db } = createInMemoryLinksDb(["1", "2"]);

    const link1 = await createLink(
      "1",
      { url: "https://example.com/1", slug: "one" },
      db,
    );
    const link2 = await createLink(
      "2",
      { url: "https://example.com/2", slug: "two" },
      db,
    );

    const user1Links = await listLinks("1", db);
    assert.equal(user1Links.length, 1);
    assert.equal(user1Links[0].id, link1.id);

    await assert.rejects(
      () => updateLink("1", link2.id, { title: "Hijack" }, db),
      (err: unknown) => err instanceof HttpError && err.status === 404,
    );

    await assert.rejects(
      () => deleteLink("1", link2.id, db),
      (err: unknown) => err instanceof HttpError && err.status === 404,
    );

    await assert.rejects(
      () => updateLink("1", "abc", { title: "Bad ID" }, db),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );

    await assert.rejects(
      () => deleteLink("1", "12abc", db),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );

    const updated = await updateLink(
      "1",
      link1.id,
      { slug: "one-updated", isPublic: false, title: "Updated" },
      db,
    );
    assert.equal(updated.slug, "one-updated");
    assert.equal(updated.isPublic, false);
    assert.equal(updated.title, "Updated");

    await deleteLink("1", link1.id, db);
    assert.equal((await listLinks("1", db)).length, 0);
    assert.equal((await listLinks("2", db)).length, 1);
  });

  it("enforces the 50-link limit under concurrent creation requests", async () => {
    const { pool: db } = createInMemoryLinksDb(["1", "2"]);

    const results = await Promise.allSettled(
      Array.from({ length: MAX_LINKS_PER_USER + 5 }, (_, idx) =>
        createLink(
          "1",
          { url: `https://example.com/${idx}`, slug: `slug-${idx}` },
          db,
        ),
      ),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    assert.equal(fulfilled.length, MAX_LINKS_PER_USER);
    assert.equal(rejected.length, 5);
    for (const r of rejected) {
      assert.ok(r.reason instanceof HttpError);
      assert.equal(r.reason.status, 400);
    }

    const user1Links = await listLinks("1", db);
    assert.equal(user1Links.length, MAX_LINKS_PER_USER);

    // A second user still has their own independent 50-link allowance.
    const user2Link = await createLink(
      "2",
      { url: "https://example.com/u2", slug: "slug-0" },
      db,
    );
    assert.equal(user2Link.userId, "2");
  });
});

describe("links HTTP routes", () => {
  it("requires auth and performs CRUD using JWT userId only", async () => {
    const app = createApp();
    const memDb = createInMemoryLinksDb(["10", "20"]);
    const originalQuery = pool.query.bind(pool);
    const originalConnect = pool.connect.bind(pool);

    pool.query = memDb.pool.query as typeof pool.query;
    pool.connect = memDb.pool.connect as typeof pool.connect;

    const user10Cookie = `token=${signAuthToken({ userId: "10", username: "u10" })}`;
    const user20Cookie = `token=${signAuthToken({ userId: "20", username: "u20" })}`;

    try {
      await withServer(app, async (baseUrl) => {
        const unauthRes = await fetch(`${baseUrl}/api/links`);
        assert.equal(unauthRes.status, 401);

        const createRes = await fetch(`${baseUrl}/api/links`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: user10Cookie,
          },
          body: JSON.stringify({
            userId: "20",
            url: "https://github.com/u10",
            slug: "github",
            title: "My GitHub",
          }),
        });
        assert.equal(createRes.status, 201);
        const createdBody = (await createRes.json()) as {
          link: { id: string; userId: string; slug: string };
        };
        assert.equal(createdBody.link.userId, "10");
        assert.equal(createdBody.link.slug, "github");

        const listRes = await fetch(`${baseUrl}/api/links`, {
          headers: { cookie: user10Cookie },
        });
        assert.equal(listRes.status, 200);
        const listBody = (await listRes.json()) as {
          links: Array<{ id: string }>;
        };
        assert.equal(listBody.links.length, 1);

        const otherPatch = await fetch(
          `${baseUrl}/api/links/${createdBody.link.id}`,
          {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              cookie: user20Cookie,
            },
            body: JSON.stringify({ title: "Nope" }),
          },
        );
        assert.equal(otherPatch.status, 404);

        const badIdDelete = await fetch(`${baseUrl}/api/links/not-digits`, {
          method: "DELETE",
          headers: { cookie: user10Cookie },
        });
        assert.equal(badIdDelete.status, 400);

        const deleteRes = await fetch(
          `${baseUrl}/api/links/${createdBody.link.id}`,
          {
            method: "DELETE",
            headers: { cookie: user10Cookie },
          },
        );
        assert.equal(deleteRes.status, 200);
        assert.deepEqual(await deleteRes.json(), { ok: true });
      });
    } finally {
      pool.query = originalQuery;
      pool.connect = originalConnect;
    }
  });
});
