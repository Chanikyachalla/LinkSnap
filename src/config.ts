import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z
    .string({ error: "NODE_ENV is required" })
    .trim()
    .min(1, "NODE_ENV is required"),
  PORT: z
    .string({ error: "PORT is required" })
    .trim()
    .min(1, "PORT is required")
    .regex(/^\d+$/, "PORT must be an integer between 1 and 65535")
    .transform((value) => Number(value))
    .refine(
      (value) => Number.isInteger(value) && value >= 1 && value <= 65535,
      "PORT must be an integer between 1 and 65535",
    ),
  BASE_URL: z.url({ error: "BASE_URL must be a valid URL" }),
  DATABASE_URL: z.url({ error: "DATABASE_URL must be a valid URL" }),
  REDIS_URL: z.url({ error: "REDIS_URL must be a valid URL" }),
  JWT_SECRET: z
    .string({ error: "JWT_SECRET is required" })
    .min(32, "JWT_SECRET must be at least 32 characters"),
  RUN_WORKER: z
    .enum(["true", "false"], {
      error: 'RUN_WORKER must be "true" or "false"',
    })
    .transform((value) => value === "true"),
});

export type Config = z.infer<typeof envSchema>;

export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join(".") : "env";
        return `- ${key}: ${issue.message}`;
      })
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  try {
    return parseConfig(env);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Invalid environment configuration";
    console.error(message);
    process.exit(1);
  }
}

export const config = loadConfig();
