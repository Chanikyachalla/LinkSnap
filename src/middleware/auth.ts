import type { RequestHandler } from "express";
import {
  verifyAuthToken,
  type AuthTokenPayload,
} from "../services/authService.js";

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

/** Verifies the JWT token cookie and attaches { userId, username } to req.user. */
export const requireAuth: RequestHandler = (req, res, next) => {
  const token: unknown = req.cookies?.token;

  if (typeof token !== "string" || token.length === 0) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    req.user = verifyAuthToken(token);
    next();
  } catch {
    res.status(401).json({ error: "Unauthorized" });
  }
};
