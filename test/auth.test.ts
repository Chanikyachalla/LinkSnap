import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";
import { pool } from "../src/db.js";
import { requireAuth } from "../src/middleware/auth.js";
import {
  HttpError,
  RESERVED_USERNAMES,
  loginUser,
  registerUser,
  signAuthToken,
  type QueryExecutor,
} from "../src/services/authService.js";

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

describe("authService", () => {
  it("lowercases username and email, hashes password with cost 12, and signs 1d HS256 JWT", async () => {
    let capturedSql = "";
    let capturedParams: unknown[] = [];

    const mockDb: QueryExecutor = {
      async query<T extends Record<string, unknown>>(
        sql: string,
        params?: unknown[],
      ) {
        capturedSql = sql;
        capturedParams = params ?? [];
        return {
          rows: [
            {
              id: "42",
              username: String(capturedParams[0]),
              email: String(capturedParams[1]),
            } as unknown as T,
          ],
        };
      },
    };

    const result = await registerUser(
      {
        username: "  Alice_Dev ",
        email: "  Alice@Example.COM ",
        password: "password123",
      },
      mockDb,
    );

    assert.match(capturedSql, /\$1/);
    assert.equal(capturedParams[0], "alice_dev");
    assert.equal(capturedParams[1], "alice@example.com");

    const storedHash = String(capturedParams[2]);
    assert.equal(bcrypt.getRounds(storedHash), 12);
    assert.equal(await bcrypt.compare("password123", storedHash), true);

    assert.deepEqual(result.user, {
      id: "42",
      username: "alice_dev",
      email: "alice@example.com",
    });

    const decoded = jwt.verify(result.token, config.JWT_SECRET, {
      algorithms: ["HS256"],
      complete: true,
    });
    assert.equal(decoded.header.alg, "HS256");
    const payload = decoded.payload as jwt.JwtPayload;
    assert.equal(payload.userId, "42");
    assert.equal(payload.username, "alice_dev");
    assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 86400);
  });

  it("enforces password length between 8 and 72 characters", async () => {
    const noopDb: QueryExecutor = {
      async query() {
        return { rows: [] };
      },
    };

    await assert.rejects(
      () =>
        registerUser(
          { username: "alice", email: "a@example.com", password: "1234567" },
          noopDb,
        ),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );

    await assert.rejects(
      () =>
        registerUser(
          {
            username: "alice",
            email: "a@example.com",
            password: "a".repeat(73),
          },
          noopDb,
        ),
      (err: unknown) => err instanceof HttpError && err.status === 400,
    );
  });

  it("rejects all reserved usernames", async () => {
    const noopDb: QueryExecutor = {
      async query() {
        return { rows: [] };
      },
    };

    for (const reserved of RESERVED_USERNAMES) {
      await assert.rejects(
        () =>
          registerUser(
            {
              username: reserved.toUpperCase(),
              email: "u@example.com",
              password: "password123",
            },
            noopDb,
          ),
        (err: unknown) => err instanceof HttpError && err.status === 400,
      );
    }
  });

  it("returns 409 when Postgres throws unique violation 23505", async () => {
    const conflictDb: QueryExecutor = {
      async query() {
        const err = new Error("duplicate key") as Error & { code?: string };
        err.code = "23505";
        throw err;
      },
    };

    await assert.rejects(
      () =>
        registerUser(
          {
            username: "alice",
            email: "alice@example.com",
            password: "password123",
          },
          conflictDb,
        ),
      (err: unknown) => err instanceof HttpError && err.status === 409,
    );
  });

  it("returns identical error message for unknown email and wrong password", async () => {
    const passwordHash = await bcrypt.hash("correct-password", 4);

    const missingUserDb: QueryExecutor = {
      async query() {
        return { rows: [] };
      },
    };

    const existingUserDb: QueryExecutor = {
      async query<T extends Record<string, unknown>>() {
        return {
          rows: [
            {
              id: "7",
              username: "alice",
              email: "alice@example.com",
              password_hash: passwordHash,
            } as unknown as T,
          ],
        };
      },
    };

    let unknownEmailErr: HttpError | undefined;
    try {
      await loginUser(
        { email: "missing@example.com", password: "wrong-password" },
        missingUserDb,
      );
    } catch (err) {
      unknownEmailErr = err as HttpError;
    }

    let wrongPasswordErr: HttpError | undefined;
    try {
      await loginUser(
        { email: "ALICE@example.com", password: "wrong-password" },
        existingUserDb,
      );
    } catch (err) {
      wrongPasswordErr = err as HttpError;
    }

    assert.ok(unknownEmailErr instanceof HttpError);
    assert.ok(wrongPasswordErr instanceof HttpError);
    assert.equal(unknownEmailErr.status, 401);
    assert.equal(wrongPasswordErr.status, 401);
    assert.equal(unknownEmailErr.message, wrongPasswordErr.message);

    const validLogin = await loginUser(
      { email: "  ALICE@Example.com ", password: "correct-password" },
      existingUserDb,
    );
    assert.deepEqual(validLogin.user, {
      id: "7",
      username: "alice",
      email: "alice@example.com",
    });
    assert.ok(validLogin.token.length > 0);
  });
});

describe("requireAuth middleware", () => {
  it("returns 401 JSON when token cookie is missing or invalid, and attaches req.user when valid", async () => {
    const app = express();
    app.use(cookieParser());
    app.get("/protected", requireAuth, (req, res) => {
      res.json({ user: req.user });
    });

    await withServer(app, async (baseUrl) => {
      const missingRes = await fetch(`${baseUrl}/protected`);
      assert.equal(missingRes.status, 401);
      assert.deepEqual(await missingRes.json(), { error: "Unauthorized" });

      const invalidRes = await fetch(`${baseUrl}/protected`, {
        headers: { cookie: "token=not-a-valid-jwt" },
      });
      assert.equal(invalidRes.status, 401);
      assert.deepEqual(await invalidRes.json(), { error: "Unauthorized" });

      const token = signAuthToken({ userId: "99", username: "bob" });
      const validRes = await fetch(`${baseUrl}/protected`, {
        headers: { cookie: `token=${token}` },
      });
      assert.equal(validRes.status, 200);
      assert.deepEqual(await validRes.json(), {
        user: { userId: "99", username: "bob" },
      });
    });
  });
});

describe("auth HTTP routes", () => {
  it("sets trust proxy to 1 on createApp()", () => {
    const app = createApp();
    assert.equal(app.get("trust proxy"), 1);
  });

  it("sets httpOnly lax token cookie on register and login, and clears it on logout", async () => {
    const app = createApp();
    const passwordHash = await bcrypt.hash("password123", 4);
    const originalQuery = pool.query.bind(pool);

    pool.query = (async (sql: string, params?: unknown[]) => {
      if (sql.includes("INSERT INTO users")) {
        return {
          rows: [
            {
              id: "101",
              username: String(params?.[0] ?? ""),
              email: String(params?.[1] ?? ""),
            },
          ],
        };
      }
      if (sql.includes("SELECT id, username, email, password_hash")) {
        return {
          rows: [
            {
              id: "101",
              username: "bob",
              email: "bob@example.com",
              password_hash: passwordHash,
            },
          ],
        };
      }
      return { rows: [] };
    }) as typeof pool.query;

    try {
      await withServer(app, async (baseUrl) => {
        const regRes = await fetch(`${baseUrl}/api/auth/register`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: "Bob",
            email: "Bob@Example.com",
            password: "password123",
          }),
        });
        assert.equal(regRes.status, 201);
        assert.deepEqual(await regRes.json(), {
          user: { id: "101", username: "bob", email: "bob@example.com" },
        });
        const regCookie = regRes.headers.get("set-cookie") ?? "";
        assert.match(regCookie, /^token=[^;]+/);
        assert.match(regCookie, /HttpOnly/i);
        assert.match(regCookie, /SameSite=Lax/i);
        assert.match(regCookie, /Path=\//i);

        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: "bob@example.com",
            password: "password123",
          }),
        });
        assert.equal(loginRes.status, 200);
        const loginCookie = loginRes.headers.get("set-cookie") ?? "";
        assert.match(loginCookie, /^token=[^;]+/);
        assert.match(loginCookie, /HttpOnly/i);
        assert.match(loginCookie, /SameSite=Lax/i);

        const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
          method: "POST",
        });
        assert.equal(logoutRes.status, 200);
        assert.deepEqual(await logoutRes.json(), { ok: true });
        const logoutCookie = logoutRes.headers.get("set-cookie") ?? "";
        assert.match(logoutCookie, /^token=;/);
        assert.match(logoutCookie, /HttpOnly/i);
        assert.match(logoutCookie, /SameSite=Lax/i);
      });
    } finally {
      pool.query = originalQuery;
    }
  });
});
