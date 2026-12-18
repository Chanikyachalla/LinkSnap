import { Router, type CookieOptions } from "express";
import { config } from "../config.js";
import { loginUser, registerUser } from "../services/authService.js";

const TOKEN_COOKIE_NAME = "token";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function getBaseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production",
    path: "/",
  };
}

export const authRouter = Router();

authRouter.post("/register", async (req, res) => {
  const { user, token } = await registerUser(req.body);
  res.cookie(TOKEN_COOKIE_NAME, token, {
    ...getBaseCookieOptions(),
    maxAge: ONE_DAY_MS,
  });
  res.status(201).json({ user });
});

authRouter.post("/login", async (req, res) => {
  const { user, token } = await loginUser(req.body);
  res.cookie(TOKEN_COOKIE_NAME, token, {
    ...getBaseCookieOptions(),
    maxAge: ONE_DAY_MS,
  });
  res.status(200).json({ user });
});

authRouter.post("/logout", (_req, res) => {
  res.clearCookie(TOKEN_COOKIE_NAME, getBaseCookieOptions());
  res.status(200).json({ ok: true });
});
  