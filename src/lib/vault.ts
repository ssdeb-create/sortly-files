import { ApiError, apiRequest } from "./api";
import { classifyFile, type SortDecision } from "./sort.functions";
import { extractContent } from "./extract";

export type FolderRow = {
  id: string;
  name: string;
  description: string | null;
  color: string;
  created_by_ai: boolean;
  created_at: string;
};

export type FileRow = {
  id: string;
  folder_id: string | null;
  name: string;
  mime_type: string;
  size: number;
  storage_path: string;
  summary: string | null;
  tags: string[];
  starred: boolean;
  trashed: boolean;
  trashed_at: string | null;
  content_hash: string | null;
  duplicate_of: string | null;
  source: string;
  created_at: string;
  updated_at: string;
};

export const DUPLICATES_FOLDER = "Duplicates";
export const TRASH_RETENTION_DAYS = 30;

/** Days left before a trashed file is purged automatically. */
export function daysLeftInTrash(file: FileRow) {
  const from = file.trashed_at ?? file.updated_at;
  const elapsed = (Date.now() - new Date(from).getTime()) / 86_400_000;
  return Math.max(0, Math.ceil(TRASH_RETENTION_DAYS - elapsed));
}

/** SHA-256 of the file bytes — identical content always produces the same value. */
export async function hashFile(file: Blob) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type SortEventRow = {
  id: string;
  file_id: string | null;
  file_name: string;
  folder_id: string | null;
  folder_name: string;
  previous_folder_id: string | null;
  reason: string | null;
  confidence: number | null;
  created_folder: boolean;
  undone: boolean;
  created_at: string;
};

export async function listFolders() {
  const res = await apiRequest<{ data: FolderRow[] }>("/api/folders");
  return res.data ?? [];
}

export async function listFiles() {
  const res = await apiRequest<{ data: FileRow[] }>("/api/files");
  return res.data ?? [];
}

export async function listActivity() {
  const res = await apiRequest<{ data: SortEventRow[] }>("/api/activity");
  return res.data ?? [];
}

const PALETTE = ["amber", "cyan", "violet", "rose", "emerald", "sky", "orange"];

export async function createFolder(
  _userId: string,
  name: string,
  description = "",
  byAi = false,
) {
  const clean = name.trim() || "Unsorted";
  const res = await apiRequest<{ data: FolderRow }>("/api/folders", {
    method: "POST",
    body: {
      name: clean,
      description,
      created_by_ai: byAi,
      color: PALETTE[Math.floor(Math.random() * PALETTE.length)] ?? "amber",
    },
  });
  return res.data;
}

export async function renameFolder(id: string, name: string) {
  await apiRequest(`/api/folders/${id}`, {
    method: "PATCH",
    body: { name },
  });
}

export async function deleteFolder(id: string) {
  await apiRequest(`/api/folders/${id}`, { method: "DELETE" });
}

export async function renameFile(id: string, name: string) {
  await apiRequest(`/api/files/${id}`, {
    method: "PATCH",
    body: { name },
  });
}

export async function moveFile(id: string, folderId: string | null) {
  await apiRequest(`/api/files/${id}`, {
    method: "PATCH",
    body: { folder_id: folderId },
  });
}

export async function setStarred(id: string, starred: boolean) {
  await apiRequest(`/api/files/${id}`, {
    method: "PATCH",
    body: { starred },
  });
}

export async function setTrashed(id: string, trashed: boolean) {
  await apiRequest(`/api/files/${id}`, {
    method: "PATCH",
    body: { trashed, trashed_at: trashed ? new Date().toISOString() : null },
  });
}

export async function deleteFileForever(file: FileRow) {
  await apiRequest(`/api/files/${file.id}`, { method: "DELETE" });
  urlCache.delete(file.id);
}

/** Permanently remove everything sitting in trash. */
export async function emptyTrash(rows: FileRow[]) {
  const trashed = rows.filter((f) => f.trashed);
  if (!trashed.length) return 0;
  const res = await apiRequest<{ deleted: number }>("/api/files/bulk-delete", {
    method: "POST",
    body: { ids: trashed.map((f) => f.id) },
  });
  for (const f of trashed) urlCache.delete(f.id);
  return res.deleted;
}

/** Delete trashed files older than the retention window (runs on load). */
export async function purgeExpiredTrash(rows: FileRow[]) {
  const cutoff = Date.now() - TRASH_RETENTION_DAYS * 86_400_000;
  const expired = rows.filter(
    (f) => f.trashed && new Date(f.trashed_at ?? f.updated_at).getTime() < cutoff,
  );
  if (!expired.length) return 0;
  const res = await apiRequest<{ deleted: number }>("/api/files/bulk-delete", {
    method: "POST",
    body: { ids: expired.map((f) => f.id) },
  });
  for (const f of expired) urlCache.delete(f.id);
  return res.deleted;
}

const urlCache = new Map<string, { url: string; expiresAt: number }>();

/** Signed URL, cached in memory so re-opening a file never re-signs or re-downloads. */
export async function fileUrl(fileId: string, download = false) {
  const cacheKey = download ? `${fileId}:dl` : fileId;
  const hit = urlCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() + 30_000) return hit.url;
  const res = await apiRequest<{ url: string; expiresIn: number }>(
    `/api/files/${fileId}/url${download ? "?download=1" : ""}`,
  );
  urlCache.set(cacheKey, {
    url: res.url,
    expiresAt: Date.now() + (res.expiresIn ?? 600) * 1000,
  });
  return res.url;
}

async function downloadFileBlob(fileId: string): Promise<Blob> {
  const url = await fileUrl(fileId);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download file (${res.status})`);
  return res.blob();
}

async function uploadBlobToVault(file: File): Promise<{ storagePath: string; contentType: string }> {
  const contentType = file.type || "application/octet-stream";
  const presigned = await apiRequest<{
    storagePath: string;
    uploadUrl: string;
    contentType: string;
  }>("/api/files/presign-upload", {
    method: "POST",
    body: {
      fileName: file.name,
      mimeType: contentType,
      size: file.size,
    },
  });

  const putRes = await fetch(presigned.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": presigned.contentType,
    },
    body: file,
  });
  if (!putRes.ok) {
    throw new Error(`Upload to object storage failed (${putRes.status})`);
  }

  return { storagePath: presigned.storagePath, contentType: presigned.contentType };
}

export async function setSummary(id: string, summary: string, tags: string[]) {
  await apiRequest(`/api/files/${id}`, {
    method: "PATCH",
    body: { summary, tags },
  });
}

export type IngestResult = {
  file: FileRow;
  folderName: string;
  reason: string;
  createdFolder: boolean;
  duplicate?: boolean;
};

/** Find or create a folder by exact name (case-insensitive). */
export async function ensureFolder(
  userId: string,
  folders: FolderRow[],
  name: string,
  description = "",
) {
  const existing = folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (existing) return { folder: existing, created: false };
  return { folder: await createFolder(userId, name, description, true), created: true };
}

async function classifyOrFallback(input: {
  fileName: string;
  mimeType: string;
  size: number;
  excerpt: string;
  imageDataUrl: string | null;
  folders: FolderRow[];
}): Promise<SortDecision> {
  try {
    return await classifyFile({
      data: {
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.size,
        excerpt: input.excerpt,
        imageDataUrl: input.imageDataUrl,
        folders: input.folders.map((f) => ({ name: f.name, description: f.description })),
      },
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === "AI_NOT_CONFIGURED") {
      return {
        folder: "Unsorted",
        folderDescription: "Uploaded files waiting for AI sorting",
        isNewFolder: true,
        summary: "",
        tags: [],
        reason: "AI key not configured yet — add GEMINI_API_KEY in Render to enable auto-sorting.",
        confidence: 0,
      };
    }
    throw err;
  }
}

/** Upload a file, let the AI read its content, and file it into the right folder. */
export async function ingestFile(
  userId: string,
  file: File,
  source: "upload" | "share" | "device",
  folders: FolderRow[],
): Promise<IngestResult> {
  const contentHash = await hashFile(file);

  // Identical content already stored? Park the copy in Duplicates and skip the AI.
  const dupCheck = await apiRequest<{ data: FileRow | null }>("/api/files/find-duplicate", {
    method: "POST",
    body: { content_hash: contentHash },
  });
  const twin = dupCheck.data;

  if (twin) {
    const { folder, created } = await ensureFolder(
      userId,
      folders,
      DUPLICATES_FOLDER,
      "Exact copies of files already in your vault. Safe to delete or restore.",
    );
    const { storagePath, contentType } = await uploadBlobToVault(file);
    const insertedRes = await apiRequest<{ data: FileRow }>("/api/files", {
      method: "POST",
      body: {
        folder_id: folder.id,
        name: file.name,
        mime_type: contentType,
        size: file.size,
        storage_path: storagePath,
        summary: twin.summary,
        tags: twin.tags,
        source,
        content_hash: contentHash,
        duplicate_of: twin.id,
      },
    });
    const dupRow = insertedRes.data;
    const reason = `Identical to "${twin.name}" already in your vault.`;
    await apiRequest("/api/activity", {
      method: "POST",
      body: {
        file_id: dupRow.id,
        file_name: file.name,
        folder_id: folder.id,
        folder_name: folder.name,
        reason,
        created_folder: created,
      },
    });

    return {
      file: dupRow,
      folderName: folder.name,
      reason,
      createdFolder: created,
      duplicate: true,
    };
  }

  const { excerpt, imageDataUrl } = await extractContent(file);
  const decision = await classifyOrFallback({
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    excerpt,
    imageDataUrl,
    folders,
  });

  let folder = folders.find((f) => f.name.toLowerCase() === decision.folder.toLowerCase());
  let createdFolder = false;
  if (!folder) {
    folder = await createFolder(userId, decision.folder, decision.folderDescription, true);
    createdFolder = true;
  }

  const { storagePath, contentType } = await uploadBlobToVault(file);
  const insertedRes = await apiRequest<{ data: FileRow }>("/api/files", {
    method: "POST",
    body: {
      folder_id: folder.id,
      name: file.name,
      mime_type: contentType,
      size: file.size,
      storage_path: storagePath,
      summary: decision.summary,
      tags: decision.tags,
      source,
      content_hash: contentHash,
    },
  });
  const inserted = insertedRes.data;

  await apiRequest("/api/activity", {
    method: "POST",
    body: {
      file_id: inserted.id,
      file_name: file.name,
      folder_id: folder.id,
      folder_name: folder.name,
      reason: decision.reason,
      confidence: decision.confidence,
      created_folder: createdFolder,
    },
  });

  return {
    file: inserted,
    folderName: folder.name,
    reason: decision.reason,
    createdFolder,
  };
}

/** Re-run the AI on an already stored file (used by "Re-sort"). */
export async function resortFile(userId: string, row: FileRow, folders: FolderRow[]) {
  const blob = await downloadFileBlob(row.id);
  const asFile = new File([blob], row.name, { type: row.mime_type });
  const { excerpt, imageDataUrl } = await extractContent(asFile);

  const decision = await classifyFile({
    data: {
      fileName: row.name,
      mimeType: row.mime_type,
      size: row.size,
      excerpt,
      imageDataUrl,
      folders: folders.map((f) => ({ name: f.name, description: f.description })),
    },
  });

  let folder = folders.find((f) => f.name.toLowerCase() === decision.folder.toLowerCase());
  let createdFolder = false;
  if (!folder) {
    folder = await createFolder(userId, decision.folder, decision.folderDescription, true);
    createdFolder = true;
  }

  await apiRequest(`/api/files/${row.id}`, {
    method: "PATCH",
    body: { folder_id: folder.id, summary: decision.summary, tags: decision.tags },
  });

  await apiRequest("/api/activity", {
    method: "POST",
    body: {
      file_id: row.id,
      file_name: row.name,
      folder_id: folder.id,
      folder_name: folder.name,
      previous_folder_id: row.folder_id,
      reason: decision.reason,
      confidence: decision.confidence,
      created_folder: createdFolder,
    },
  });

  return { folderName: folder.name, reason: decision.reason };
}

export async function undoSort(event: SortEventRow) {
  await apiRequest(`/api/activity/${event.id}/undo`, { method: "POST" });
}

export type DuplicateScanResult = { checked: number; moved: number; folderName: string };

/**
 * Fingerprint every stored file (downloading only those missing a hash) and move
 * every later copy of the same content into the Duplicates folder.
 */
export async function scanDuplicates(
  userId: string,
  rows: FileRow[],
  folders: FolderRow[],
  onProgress?: (done: number, total: number) => void,
): Promise<DuplicateScanResult> {
  const live = rows
    .filter((f) => !f.trashed)
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  const missing = live.filter((f) => !f.content_hash);
  let done = 0;
  for (const row of missing) {
    try {
      const blob = await downloadFileBlob(row.id);
      const hash = await hashFile(blob);
      row.content_hash = hash;
      await apiRequest(`/api/files/${row.id}`, {
        method: "PATCH",
        body: { content_hash: hash },
      });
    } catch {
      /* unreadable file — skip */
    }
    onProgress?.(++done, missing.length);
  }

  const seen = new Map<string, FileRow>();
  const dupes: { row: FileRow; original: FileRow }[] = [];
  for (const row of live) {
    if (!row.content_hash) continue;
    const first = seen.get(row.content_hash);
    if (!first) {
      seen.set(row.content_hash, row);
      continue;
    }
    if (row.duplicate_of) continue;
    dupes.push({ row, original: first });
  }

  if (!dupes.length) return { checked: live.length, moved: 0, folderName: DUPLICATES_FOLDER };

  const { folder } = await ensureFolder(
    userId,
    folders,
    DUPLICATES_FOLDER,
    "Exact copies of files already in your vault. Safe to delete or restore.",
  );

  for (const { row, original } of dupes) {
    await apiRequest(`/api/files/${row.id}`, {
      method: "PATCH",
      body: { folder_id: folder.id, duplicate_of: original.id },
    });
    await apiRequest("/api/activity", {
      method: "POST",
      body: {
        file_id: row.id,
        file_name: row.name,
        folder_id: folder.id,
        folder_name: folder.name,
        previous_folder_id: row.folder_id,
        reason: `Identical to "${original.name}".`,
      },
    });
  }

  return { checked: live.length, moved: dupes.length, folderName: folder.name };
}

/** Restore a duplicate back to the folder it was copied from. */
export async function restoreDuplicate(row: FileRow, rows: FileRow[]) {
  const original = rows.find((f) => f.id === row.duplicate_of);
  await apiRequest(`/api/files/${row.id}`, {
    method: "PATCH",
    body: { folder_id: original?.folder_id ?? null, duplicate_of: null },
  });
}

/** Download the given files and bundle them into a single .zip. */
export async function downloadAsZip(rows: FileRow[], zipName: string) {
  const { zipFiles } = await import("./zip");
  const entries: { name: string; data: Uint8Array }[] = [];
  const used = new Set<string>();
  for (const row of rows) {
    try {
      const data = await downloadFileBlob(row.id);
      let name = row.name;
      let n = 2;
      while (used.has(name)) {
        const dot = row.name.lastIndexOf(".");
        name =
          dot > 0
            ? `${row.name.slice(0, dot)} (${n})${row.name.slice(dot)}`
            : `${row.name} (${n})`;
        n++;
      }
      used.add(name);
      entries.push({ name, data: new Uint8Array(await data.arrayBuffer()) });
    } catch {
      /* skip unreadable files */
    }
  }
  if (!entries.length) throw new Error("Nothing to zip");
  const blob = await zipFiles(entries);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = zipName.endsWith(".zip") ? zipName : `${zipName}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return entries.length;
}
