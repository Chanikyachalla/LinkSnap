import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";
import { pool } from "../db.js";

const BCRYPT_COST = 12;

export const RESERVED_USERNAMES = new Set([
  "api",
  "login",
  "logout",
  "register",
  "dashboard",
  "health",
  "static",
  "public",
  "admin",
  "about",
  "assets",
  "favicon",
  "robots",
]);

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export interface QueryExecutor {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export interface PublicUser {
  id: string;
  username: string;
  email: string;
}

export interface AuthTokenPayload {
  userId: string;
  username: string;
}

export interface AuthResult {
  user: PublicUser;
  token: string;
}

const registerSchema = z.object({
  username: z
    .string({ error: "Username is required" })
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9_-]{3,30}$/,
      "Username must be 3 to 30 characters using lowercase letters, numbers, _ or -",
    )
    .refine((value) => !RESERVED_USERNAMES.has(value), "Username is reserved"),
  email: z
    .string({ error: "Email is required" })
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: "Valid email is required" })),
  password: z
    .string({ error: "Password is required" })
    .min(8, "Password must be at least 8 characters")
    .max(72, "Password must be at most 72 characters"),
});

const loginSchema = z.object({
  email: z
    .string({ error: "Email is required" })
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: "Valid email is required" })),
  password: z
    .string({ error: "Password is required" })
    .min(1, "Password is required"),
});

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const firstMessage = result.error.issues[0]?.message ?? "Invalid request";
    throw new HttpError(400, firstMessage);
  }
  return result.data;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "23505"
  );
}

export function signAuthToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, config.JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: "1d",
  });
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, config.JWT_SECRET, {
    algorithms: ["HS256"],
  });

  if (
    typeof decoded !== "object" ||
    decoded === null ||
    typeof decoded.userId !== "string" ||
    typeof decoded.username !== "string"
  ) {
    throw new HttpError(401, "Unauthorized");
  }

  return {
    userId: decoded.userId,
    username: decoded.username,
  };
}

/** Registers a new user account and issues a signed JWT. */
export async function registerUser(
  input: unknown,
  db: QueryExecutor = pool,
): Promise<AuthResult> {
  const { username, email, password } = parseInput(registerSchema, input);
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

  try {
    const result = await db.query<{
      id: string;
      username: string;
      email: string;
    }>(
      `INSERT INTO users (username, email, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, email`,
      [username, email, passwordHash],
    );

    const user = result.rows[0];
    if (!user) {
      throw new Error("Failed to create user");
    }

    const token = signAuthToken({
      userId: user.id,
      username: user.username,
    });

    return { user, token };
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, "Username or email is already taken");
    }
    throw err;
  }
}

/** Authenticates an existing user and issues a signed JWT. */
export async function loginUser(
  input: unknown,
  db: QueryExecutor = pool,
): Promise<AuthResult> {
  const { email, password } = parseInput(loginSchema, input);

  const result = await db.query<{
    id: string;
    username: string;
    email: string;
    password_hash: string;
  }>(
    `SELECT id, username, email, password_hash
     FROM users
     WHERE email = $1`,
    [email],
  );

  const row = result.rows[0];
  if (!row) {
    throw new HttpError(401, "Invalid email or password");
  }

  const passwordValid = await bcrypt.compare(password, row.password_hash);
  if (!passwordValid) {
    throw new HttpError(401, "Invalid email or password");
  }

  const user: PublicUser = {
    id: row.id,
    username: row.username,
    email: row.email,
  };

  const token = signAuthToken({
    userId: user.id,
    username: user.username,
  });

  return { user, token };
}
