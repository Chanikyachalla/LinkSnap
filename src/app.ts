import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler, type Express } from "express";
import helmet from "helmet";
import { authRouter } from "./routes/auth.js";
import { linksRouter } from "./routes/links.js";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (res.headersSent) {
    return;
  }

  const statusCode =
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    typeof err.status === "number" &&
    err.status >= 400 &&
    err.status < 500
      ? err.status
      : 500;

  if (statusCode >= 500) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
    return;
  }

  const message =
    err instanceof Error && err.message ? err.message : "Request error";
  res.status(statusCode).json({ error: message });
};

export function createApp(): Express {
  const app = express();

  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(express.json());
  app.use(cookieParser());

  app.get("/health", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/links", linksRouter);

  app.use(errorHandler);

  return app;
}
