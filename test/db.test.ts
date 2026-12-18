import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Pool } from "pg";
import { pool } from "../src/db.js";

describe("db pool", () => {
  it("exports a single shared pg Pool with expected timeouts and error handler", () => {
    assert.ok(pool instanceof Pool);
    assert.equal(pool.options.max, 10);
    assert.equal(pool.options.idleTimeoutMillis, 30000);
    assert.equal(pool.options.connectionTimeoutMillis, 5000);
    assert.ok(pool.listenerCount("error") >= 1);
  });
});
