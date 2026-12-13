import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import express from "express";
import { createApp, errorHandler } from "../src/app.js";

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

describe("createApp", () => {
  it("GET /health returns { ok: true }", async () => {
    const app = createApp();
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/health`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
    });
  });

  it("never leaks stack traces on malformed JSON", async () => {
    const app = createApp();
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/health`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad json",
      });
      assert.equal(res.status, 400);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(typeof body.error, "string");
      assert.equal("stack" in body, false);
    });
  });

  it("errorHandler hides internal error details and stack traces on 500", async () => {
    const app = express();
    app.get("/boom", () => {
      throw new Error("secret db connection failed");
    });
    app.use(errorHandler);

    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/boom`);
        assert.equal(res.status, 500);
        const text = await res.text();
        assert.equal(text.includes("secret db connection failed"), false);
        assert.equal(text.includes("Error:"), false);
        assert.deepEqual(JSON.parse(text), { error: "Internal server error" });
      });
    } finally {
      console.error = originalConsoleError;
    }
  });
});
