import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseConfig } from "../src/config.js";

const validEnv = {
  NODE_ENV: "test",
  PORT: "3000",
  BASE_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/linksnap",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "a".repeat(32),
  RUN_WORKER: "false",
};

describe("parseConfig", () => {
  it("parses valid environment variables", () => {
    const parsed = parseConfig(validEnv);
    assert.equal(parsed.NODE_ENV, "test");
    assert.equal(parsed.PORT, 3000);
    assert.equal(parsed.BASE_URL, "http://localhost:3000");
    assert.equal(
      parsed.DATABASE_URL,
      "postgres://postgres:postgres@localhost:5432/linksnap",
    );
    assert.equal(parsed.REDIS_URL, "redis://localhost:6379");
    assert.equal(parsed.JWT_SECRET, validEnv.JWT_SECRET);
    assert.equal(parsed.RUN_WORKER, false);
  });

  it("parses RUN_WORKER='true' as true", () => {
    const parsed = parseConfig({ ...validEnv, RUN_WORKER: "true" });
    assert.equal(parsed.RUN_WORKER, true);
  });

  it("throws a clear message when required variables are missing", () => {
    assert.throws(
      () => parseConfig({}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Invalid environment configuration/);
        assert.match(err.message, /NODE_ENV/);
        assert.match(err.message, /PORT/);
        assert.match(err.message, /BASE_URL/);
        assert.match(err.message, /DATABASE_URL/);
        assert.match(err.message, /REDIS_URL/);
        assert.match(err.message, /JWT_SECRET/);
        assert.match(err.message, /RUN_WORKER/);
        return true;
      },
    );
  });

  it("rejects JWT_SECRET shorter than 32 characters", () => {
    assert.throws(
      () => parseConfig({ ...validEnv, JWT_SECRET: "short-secret" }),
      /JWT_SECRET/,
    );
  });

  it("rejects RUN_WORKER values other than 'true' or 'false'", () => {
    assert.throws(
      () => parseConfig({ ...validEnv, RUN_WORKER: "yes" }),
      /RUN_WORKER/,
    );
  });

  it("rejects invalid PORT values", () => {
    assert.throws(
      () => parseConfig({ ...validEnv, PORT: "not-a-number" }),
      /PORT/,
    );
    assert.throws(
      () => parseConfig({ ...validEnv, PORT: "0" }),
      /PORT/,
    );
  });
});
