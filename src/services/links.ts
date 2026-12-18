import { z } from "zod";
import { pool } from "../db.js";
import {
  HttpError,
  isPgUniqueViolation,
  parseInput,
} from "../utils/errors.js";

export const MAX_LINKS_PER_USER = 50;
export const MAX_URL_LENGTH = 2000;
const SLUG_REGEX = /^[a-z0-9-]{1,30}$/;
const LINK_ID_REGEX = /^\d+$/;

export interface LinksClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
  release(): void;
}

export interface LinksPool {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
  connect(): Promise<LinksClient>;
}

interface LinkRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  slug: string;
  url: string;
  title: string | null;
  is_public: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface LinkDto {
  id: string;
  userId: string;
  slug: string;
  url: string;
  title: string | null;
  isPublic: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function mapLinkRow(row: LinkRow): LinkDto {
  return {
    id: row.id,
    userId: row.user_id,
    slug: row.slug,
    url: row.url,
    title: row.title,
    isPublic: row.is_public,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const urlSchema = z
  .string({ error: "URL is required" })
  .trim()
  .min(1, "URL is required")
  .max(MAX_URL_LENGTH, `URL must be at most ${MAX_URL_LENGTH} characters`)
  .refine(isValidHttpUrl, "URL must be a valid http or https URL");

const slugSchema = z
  .string({ error: "Slug is required" })
  .regex(
    SLUG_REGEX,
    "Slug must be 1 to 30 characters using lowercase letters, numbers, or -",
  );

const titleSchema = z
  .union([
    z
      .string({ error: "Title must be a string" })
      .trim()
      .transform((value) => (value.length === 0 ? null : value)),
    z.null(),
  ])
  .optional();

const createLinkSchema = z.object({
  url: urlSchema,
  slug: slugSchema,
  title: titleSchema,
});

const updateLinkSchema = z
  .object({
    url: urlSchema.optional(),
    slug: slugSchema.optional(),
    title: titleSchema,
    isPublic: z
      .boolean({ error: "isPublic must be a boolean" })
      .optional(),
  })
  .refine(
    (data) =>
      data.url !== undefined ||
      data.slug !== undefined ||
      data.title !== undefined ||
      data.isPublic !== undefined,
    "At least one field must be provided to update",
  );

function assertValidLinkId(linkId: string): string {
  if (!LINK_ID_REGEX.test(linkId)) {
    throw new HttpError(400, "Invalid link ID");
  }
  return linkId;
}

const LINK_COLUMNS =
  "id, user_id, slug, url, title, is_public, created_at, updated_at";

/** Returns all links owned by the authenticated user. */
export async function listLinks(
  userId: string,
  db: LinksPool = pool,
): Promise<LinkDto[]> {
  const result = await db.query<LinkRow>(
    `SELECT ${LINK_COLUMNS}
     FROM links
     WHERE user_id = $1
     ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  return result.rows.map(mapLinkRow);
}

/** Creates a link for the authenticated user, enforcing the 50-link limit with row-level locking. */
export async function createLink(
  userId: string,
  input: unknown,
  db: LinksPool = pool,
): Promise<LinkDto> {
  const { url, slug, title } = parseInput(createLinkSchema, input);
  const client = await db.connect();

  try {
    await client.query("BEGIN");

    const userResult = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE id = $1 FOR UPDATE",
      [userId],
    );
    if (userResult.rows.length === 0) {
      throw new HttpError(401, "Unauthorized");
    }

    const countResult = await client.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM links WHERE user_id = $1",
      [userId],
    );
    const currentCount = countResult.rows[0]?.count ?? 0;
    if (currentCount >= MAX_LINKS_PER_USER) {
      throw new HttpError(
        400,
        `Maximum limit of ${MAX_LINKS_PER_USER} links reached`,
      );
    }

    const insertResult = await client.query<LinkRow>(
      `INSERT INTO links (user_id, slug, url, title)
       VALUES ($1, $2, $3, $4)
       RETURNING ${LINK_COLUMNS}`,
      [userId, slug, url, title ?? null],
    );

    const created = insertResult.rows[0];
    if (!created) {
      throw new Error("Failed to create link");
    }

    await client.query("COMMIT");
    return mapLinkRow(created);
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original failure if rollback fails.
    }
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, "Slug is already in use");
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Updates a link owned by the authenticated user. */
export async function updateLink(
  userId: string,
  linkId: string,
  input: unknown,
  db: LinksPool = pool,
): Promise<LinkDto> {
  const validId = assertValidLinkId(linkId);
  const data = parseInput(updateLinkSchema, input);

  const updates: string[] = [];
  const params: unknown[] = [];

  if (data.url !== undefined) {
    params.push(data.url);
    updates.push(`url = $${params.length}`);
  }
  if (data.slug !== undefined) {
    params.push(data.slug);
    updates.push(`slug = $${params.length}`);
  }
  if (data.title !== undefined) {
    params.push(data.title);
    updates.push(`title = $${params.length}`);
  }
  if (data.isPublic !== undefined) {
    params.push(data.isPublic);
    updates.push(`is_public = $${params.length}`);
  }

  updates.push("updated_at = now()");
  params.push(validId);
  const idParam = params.length;
  params.push(userId);
  const userIdParam = params.length;

  try {
    const result = await db.query<LinkRow>(
      `UPDATE links
       SET ${updates.join(", ")}
       WHERE id = $${idParam} AND user_id = $${userIdParam}
       RETURNING ${LINK_COLUMNS}`,
      params,
    );

    const updated = result.rows[0];
    if (!updated) {
      throw new HttpError(404, "Link not found");
    }

    return mapLinkRow(updated);
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, "Slug is already in use");
    }
    throw err;
  }
}

/** Deletes a link owned by the authenticated user. */
export async function deleteLink(
  userId: string,
  linkId: string,
  db: LinksPool = pool,
): Promise<void> {
  const validId = assertValidLinkId(linkId);

  const result = await db.query<{ id: string }>(
    `DELETE FROM links
     WHERE id = $1 AND user_id = $2
     RETURNING id`,
    [validId, userId],
  );

  if (result.rows.length === 0) {
    throw new HttpError(404, "Link not found");
  }
}
