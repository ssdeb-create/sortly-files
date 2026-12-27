import { Hono } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { aiMode, config } from "./config.js";
import {
  getPool,
  serializeFile,
  serializeSortEvent,
  type DbFileRow,
  type DbSortEventRow,
} from "./db.js";
import {
  buildStorageKey,
  createPresignedDownloadUrl,
  createPresignedUploadUrl,
  isOwnedKey,
  removeStorageObjects,
} from "./storage.js";
import { requireAuth, type AppVariables } from "./auth.js";
import {
  AiNotConfiguredError,
  ClassifyInputSchema,
  SummarizeInputSchema,
  classifyFileWithAI,
  summarizeFileWithAI,
} from "./ai.js";

export const app = new Hono<{ Variables: AppVariables }>();

const uuidParam = z.string().uuid();
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB per file

app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return null;
      const clean = origin.replace(/\/+$/, "");
      return config.allowedOrigins.includes(clean) ? clean : null;
    },
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    maxAge: 86400,
  }),
);

app.onError((err, c) => {
  if (err instanceof AiNotConfiguredError) {
    return c.json({ error: err.message, code: "AI_NOT_CONFIGURED" }, 503);
  }
  console.error("[api error]", err);
  return c.json({ error: "Internal server error" }, 500);
});

async function buildHealthResponse(wake: boolean) {
  let dbWarmed = false;
  if (wake && config.databaseUrl) {
    try {
      await getPool().query("SELECT 1");
      dbWarmed = true;
    } catch (err) {
      console.error("[health wake warning]", err);
    }
  }
  return {
    ok: true,
    db: config.databaseUrl ? "configured" : "missing",
    dbWarmed,
    auth: config.neonAuthBaseUrl ? "configured" : "missing",
    storage:
      config.s3Endpoint && config.s3AccessKeyId && config.s3SecretAccessKey
        ? "configured"
        : "missing",
    ai: aiMode(),
    region: process.env["VERCEL_REGION"] ?? "node",
  };
}

app.get("/healthz", async (c) => {
  const wake = c.req.query("wake") === "1";
  return c.json(await buildHealthResponse(wake));
});

app.get("/api/health", async (c) => {
  const wake = c.req.query("wake") === "1";
  return c.json(await buildHealthResponse(wake));
});

const api = new Hono<{ Variables: AppVariables }>();
api.use("*", requireAuth);

// --- Profile ---
api.get("/me", async (c) => {
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query(
    `INSERT INTO public.profiles (id, display_name)
     VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id
     RETURNING id, display_name, username, avatar_url, created_at, updated_at`,
    [user.id, user.name],
  );
  return c.json({ user, profile: rows[0] ?? null });
});

const PatchProfileSchema = z.object({
  display_name: z.string().max(120).nullable().optional(),
  username: z.string().max(60).nullable().optional(),
  avatar_url: z.string().url().max(500).nullable().optional(),
});

api.patch("/me", async (c) => {
  const user = c.get("user");
  const parsed = PatchProfileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid profile payload" }, 400);
  const pool = getPool();
  const sets: string[] = [];
  const vals: unknown[] = [user.id, user.name];
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v !== undefined) {
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
  }
  if (!sets.length) {
    const existing = await pool.query(`SELECT * FROM public.profiles WHERE id = $1`, [user.id]);
    return c.json({ profile: existing.rows[0] ?? null });
  }
  const { rows } = await pool.query(
    `INSERT INTO public.profiles (id, display_name)
     VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET ${sets.join(", ")}
     RETURNING id, display_name, username, avatar_url, created_at, updated_at`,
    vals,
  );
  return c.json({ profile: rows[0] ?? null });
});

// --- Folders ---
api.get("/folders", async (c) => {
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT id, name, description, color, created_by_ai, parent_id, created_at, updated_at
     FROM public.folders
     WHERE user_id = $1
     ORDER BY lower(name) ASC`,
    [user.id],
  );
  return c.json({ data: rows });
});

const CreateFolderSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(""),
  color: z.string().max(32).default("amber"),
  created_by_ai: z.boolean().default(false),
  parent_id: z.string().uuid().nullable().optional(),
});

api.post("/folders", async (c) => {
  const user = c.get("user");
  const parsed = CreateFolderSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid folder payload" }, 400);

  const cleanName = parsed.data.name.trim() || "Unsorted";
  const pool = getPool();
  try {
    const { rows } = await pool.query(
      `INSERT INTO public.folders (user_id, name, description, color, created_by_ai, parent_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, description, color, created_by_ai, parent_id, created_at, updated_at`,
      [
        user.id,
        cleanName,
        parsed.data.description,
        parsed.data.color,
        parsed.data.created_by_ai,
        parsed.data.parent_id ?? null,
      ],
    );
    return c.json({ data: rows[0], created: true }, 201);
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      const existing = await pool.query(
        `SELECT id, name, description, color, created_by_ai, parent_id, created_at, updated_at
         FROM public.folders
         WHERE user_id = $1 AND lower(name) = lower($2)
         LIMIT 1`,
        [user.id, cleanName],
      );
      if (existing.rows[0]) {
        return c.json({ data: existing.rows[0], created: false }, 200);
      }
    }
    throw err;
  }
});

const PatchFolderSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  color: z.string().max(32).optional(),
});

api.patch("/folders/:id", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid folder id" }, 400);
  const parsed = PatchFolderSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid folder update payload" }, 400);

  const user = c.get("user");
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (parsed.data.name !== undefined) {
    vals.push(parsed.data.name.trim());
    sets.push(`name = $${vals.length}`);
  }
  if (parsed.data.description !== undefined) {
    vals.push(parsed.data.description);
    sets.push(`description = $${vals.length}`);
  }
  if (parsed.data.color !== undefined) {
    vals.push(parsed.data.color);
    sets.push(`color = $${vals.length}`);
  }
  if (!sets.length) return c.json({ error: "Nothing to update" }, 400);

  vals.push(idCheck.data, user.id);
  const pool = getPool();
  try {
    const { rows } = await pool.query(
      `UPDATE public.folders
       SET ${sets.join(", ")}
       WHERE id = $${vals.length - 1} AND user_id = $${vals.length}
       RETURNING id, name, description, color, created_by_ai, parent_id, created_at, updated_at`,
      vals,
    );
    if (!rows[0]) return c.json({ error: "Folder not found" }, 404);
    return c.json({ data: rows[0] });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      return c.json({ error: "A folder with that name already exists." }, 409);
    }
    throw err;
  }
});

api.delete("/folders/:id", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid folder id" }, 400);
  const user = c.get("user");
  const pool = getPool();
  const res = await pool.query(`DELETE FROM public.folders WHERE id = $1 AND user_id = $2`, [
    idCheck.data,
    user.id,
  ]);
  if (res.rowCount === 0) return c.json({ error: "Folder not found" }, 404);
  return c.json({ ok: true });
});

// --- Files ---
api.get("/files", async (c) => {
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query<DbFileRow>(
    `SELECT * FROM public.files WHERE user_id = $1 ORDER BY created_at DESC`,
    [user.id],
  );
  return c.json({ data: rows.map(serializeFile) });
});

const FindDuplicateSchema = z.object({
  content_hash: z.string().min(16).max(128),
});

api.post("/files/find-duplicate", async (c) => {
  const user = c.get("user");
  const parsed = FindDuplicateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid content_hash" }, 400);
  const pool = getPool();
  const { rows } = await pool.query<DbFileRow>(
    `SELECT * FROM public.files
     WHERE user_id = $1 AND content_hash = $2 AND trashed = false AND duplicate_of IS NULL
     ORDER BY created_at ASC
     LIMIT 1`,
    [user.id, parsed.data.content_hash],
  );
  return c.json({ data: rows[0] ? serializeFile(rows[0]) : null });
});

const PresignUploadSchema = z.object({
  fileName: z.string().min(1).max(300),
  mimeType: z.string().max(150).default("application/octet-stream"),
  size: z.number().nonnegative().max(MAX_UPLOAD_BYTES),
});

api.post("/files/presign-upload", async (c) => {
  const user = c.get("user");
  const parsed = PresignUploadSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid upload request (max 100 MB per file)" }, 400);

  const contentType = parsed.data.mimeType.trim() || "application/octet-stream";
  const storagePath = buildStorageKey(user.id, parsed.data.fileName);
  const uploadUrl = await createPresignedUploadUrl(storagePath, contentType, 600);
  return c.json({ storagePath, uploadUrl, contentType });
});

const CreateFileSchema = z.object({
  folder_id: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(300),
  mime_type: z.string().max(150).default("application/octet-stream"),
  size: z.number().nonnegative().max(MAX_UPLOAD_BYTES),
  storage_path: z.string().min(1).max(500),
  summary: z.string().max(1000).nullable().optional(),
  tags: z.array(z.string().max(64)).max(20).default([]),
  source: z.enum(["upload", "share", "device"]).default("upload"),
  content_hash: z.string().max(128).nullable().optional(),
  duplicate_of: z.string().uuid().nullable().optional(),
});

api.post("/files", async (c) => {
  const user = c.get("user");
  const parsed = CreateFileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid file payload" }, 400);

  if (!isOwnedKey(user.id, parsed.data.storage_path)) {
    return c.json({ error: "Forbidden storage path" }, 403);
  }

  const pool = getPool();
  if (parsed.data.folder_id) {
    const f = await pool.query(`SELECT id FROM public.folders WHERE id = $1 AND user_id = $2`, [
      parsed.data.folder_id,
      user.id,
    ]);
    if (!f.rows[0]) return c.json({ error: "Folder not found" }, 404);
  }
  if (parsed.data.duplicate_of) {
    const dup = await pool.query(`SELECT id FROM public.files WHERE id = $1 AND user_id = $2`, [
      parsed.data.duplicate_of,
      user.id,
    ]);
    if (!dup.rows[0]) return c.json({ error: "Original file not found" }, 404);
  }

  const { rows } = await pool.query<DbFileRow>(
    `INSERT INTO public.files (
       user_id, folder_id, name, mime_type, size, storage_path,
       summary, tags, source, content_hash, duplicate_of
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      user.id,
      parsed.data.folder_id ?? null,
      parsed.data.name,
      parsed.data.mime_type || "application/octet-stream",
      Math.round(parsed.data.size),
      parsed.data.storage_path,
      parsed.data.summary ?? null,
      parsed.data.tags,
      parsed.data.source,
      parsed.data.content_hash ?? null,
      parsed.data.duplicate_of ?? null,
    ],
  );
  return c.json({ data: serializeFile(rows[0]!) }, 201);
});

const PatchFileSchema = z.object({
  name: z.string().min(1).max(300).optional(),
  folder_id: z.string().uuid().nullable().optional(),
  starred: z.boolean().optional(),
  trashed: z.boolean().optional(),
  trashed_at: z.string().datetime().nullable().optional(),
  summary: z.string().max(1000).nullable().optional(),
  tags: z.array(z.string().max(64)).max(20).optional(),
  content_hash: z.string().max(128).nullable().optional(),
  duplicate_of: z.string().uuid().nullable().optional(),
});

api.patch("/files/:id", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid file id" }, 400);
  const parsed = PatchFileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid file update payload" }, 400);

  const user = c.get("user");
  const pool = getPool();

  if (parsed.data.folder_id) {
    const f = await pool.query(`SELECT id FROM public.folders WHERE id = $1 AND user_id = $2`, [
      parsed.data.folder_id,
      user.id,
    ]);
    if (!f.rows[0]) return c.json({ error: "Folder not found" }, 404);
  }

  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const key of [
    "name",
    "folder_id",
    "starred",
    "trashed",
    "trashed_at",
    "summary",
    "tags",
    "content_hash",
    "duplicate_of",
  ] as const) {
    const value = parsed.data[key];
    if (value !== undefined) {
      vals.push(value);
      sets.push(`${key} = $${vals.length}`);
    }
  }
  if (!sets.length) return c.json({ error: "Nothing to update" }, 400);

  vals.push(idCheck.data, user.id);
  const { rows } = await pool.query<DbFileRow>(
    `UPDATE public.files
     SET ${sets.join(", ")}
     WHERE id = $${vals.length - 1} AND user_id = $${vals.length}
     RETURNING *`,
    vals,
  );
  if (!rows[0]) return c.json({ error: "File not found" }, 404);
  return c.json({ data: serializeFile(rows[0]) });
});

api.get("/files/:id/url", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid file id" }, 400);
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query<Pick<DbFileRow, "storage_path" | "name" | "mime_type">>(
    `SELECT storage_path, name, mime_type FROM public.files WHERE id = $1 AND user_id = $2`,
    [idCheck.data, user.id],
  );
  const row = rows[0];
  if (!row) return c.json({ error: "File not found" }, 404);
  if (!isOwnedKey(user.id, row.storage_path)) return c.json({ error: "Forbidden" }, 403);

  const download = c.req.query("download") === "1";
  const expiresIn = 600;
  const url = await createPresignedDownloadUrl(
    row.storage_path,
    row.name,
    row.mime_type,
    download,
    expiresIn,
  );
  return c.json({ url, expiresIn });
});

api.delete("/files/:id", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid file id" }, 400);
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query<Pick<DbFileRow, "id" | "storage_path">>(
    `DELETE FROM public.files WHERE id = $1 AND user_id = $2 RETURNING id, storage_path`,
    [idCheck.data, user.id],
  );
  if (!rows[0]) return c.json({ error: "File not found" }, 404);
  await removeStorageObjects([rows[0].storage_path]).catch((err) =>
    console.error("[storage delete warning]", err),
  );
  return c.json({ ok: true });
});

const BulkDeleteSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

api.post("/files/bulk-delete", async (c) => {
  const user = c.get("user");
  const parsed = BulkDeleteSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid ids list" }, 400);
  const pool = getPool();
  const { rows } = await pool.query<Pick<DbFileRow, "id" | "storage_path">>(
    `DELETE FROM public.files
     WHERE user_id = $1 AND id = ANY($2::uuid[])
     RETURNING id, storage_path`,
    [user.id, parsed.data.ids],
  );
  await removeStorageObjects(rows.map((r) => r.storage_path)).catch((err) =>
    console.error("[storage bulk delete warning]", err),
  );
  return c.json({ deleted: rows.length });
});

// --- Activity / Sort events ---
api.get("/activity", async (c) => {
  const user = c.get("user");
  const pool = getPool();
  const { rows } = await pool.query<DbSortEventRow>(
    `SELECT * FROM public.sort_events
     WHERE user_id = $1
     ORDER BY created_at DESC
     LIMIT 60`,
    [user.id],
  );
  return c.json({ data: rows.map(serializeSortEvent) });
});

const CreateActivitySchema = z.object({
  file_id: z.string().uuid().nullable().optional(),
  file_name: z.string().min(1).max(300),
  folder_id: z.string().uuid().nullable().optional(),
  folder_name: z.string().min(1).max(120),
  previous_folder_id: z.string().uuid().nullable().optional(),
  reason: z.string().max(1000).nullable().optional(),
  confidence: z.number().min(0).max(1).nullable().optional(),
  created_folder: z.boolean().default(false),
});

api.post("/activity", async (c) => {
  const user = c.get("user");
  const parsed = CreateActivitySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid activity payload" }, 400);
  const pool = getPool();
  const { rows } = await pool.query<DbSortEventRow>(
    `INSERT INTO public.sort_events (
       user_id, file_id, file_name, folder_id, folder_name,
       previous_folder_id, reason, confidence, created_folder
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      user.id,
      parsed.data.file_id ?? null,
      parsed.data.file_name,
      parsed.data.folder_id ?? null,
      parsed.data.folder_name,
      parsed.data.previous_folder_id ?? null,
      parsed.data.reason ?? null,
      parsed.data.confidence ?? null,
      parsed.data.created_folder,
    ],
  );
  return c.json({ data: serializeSortEvent(rows[0]!) }, 201);
});

api.post("/activity/:id/undo", async (c) => {
  const idCheck = uuidParam.safeParse(c.req.param("id"));
  if (!idCheck.success) return c.json({ error: "Invalid event id" }, 400);
  const user = c.get("user");
  const pool = getPool();

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<DbSortEventRow>(
      `UPDATE public.sort_events
       SET undone = true
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [idCheck.data, user.id],
    );
    const event = rows[0];
    if (!event) {
      await client.query("ROLLBACK");
      return c.json({ error: "Activity event not found" }, 404);
    }
    if (event.file_id) {
      let targetFolderId = event.previous_folder_id;
      if (targetFolderId) {
        const folderCheck = await client.query(
          `SELECT id FROM public.folders WHERE id = $1 AND user_id = $2`,
          [targetFolderId, user.id],
        );
        if (!folderCheck.rows[0]) targetFolderId = null;
      }
      await client.query(
        `UPDATE public.files
         SET folder_id = $1
         WHERE id = $2 AND user_id = $3`,
        [targetFolderId, event.file_id, user.id],
      );
    }
    await client.query("COMMIT");
    return c.json({ data: serializeSortEvent(event) });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});

// --- AI ---
api.post(
  "/ai/classify",
  bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (c) => c.json({ error: "Payload too large for AI classification (max 4 MB)" }, 413),
  }),
  async (c) => {
    const parsed = ClassifyInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid classification payload" }, 400);
    const result = await classifyFileWithAI(parsed.data);
    return c.json(result);
  },
);

api.post(
  "/ai/summarize",
  bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (c) => c.json({ error: "Payload too large for AI summarization (max 4 MB)" }, 413),
  }),
  async (c) => {
    const parsed = SummarizeInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid summarization payload" }, 400);
    const result = await summarizeFileWithAI(parsed.data);
    return c.json(result);
  },
);

app.route("/api", api);
