import pg from "pg";
import { config } from "./config.js";

const { Pool } = pg;

let _pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  if (!_pool) {
    if (!config.databaseUrl) {
      throw new Error("DATABASE_URL is not configured.");
    }
    _pool = new Pool({
      connectionString: config.databaseUrl,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    });
  }
  return _pool;
}

export async function closePool(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = undefined;
  }
}

export type DbFileRow = {
  id: string;
  user_id: string;
  folder_id: string | null;
  name: string;
  mime_type: string;
  size: string | number;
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

export function serializeFile(row: DbFileRow) {
  return {
    id: row.id,
    folder_id: row.folder_id,
    name: row.name,
    mime_type: row.mime_type,
    size: Number(row.size) || 0,
    storage_path: row.storage_path,
    summary: row.summary,
    tags: Array.isArray(row.tags) ? row.tags : [],
    starred: Boolean(row.starred),
    trashed: Boolean(row.trashed),
    trashed_at: row.trashed_at,
    content_hash: row.content_hash,
    duplicate_of: row.duplicate_of,
    source: row.source,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export type DbSortEventRow = {
  id: string;
  user_id: string;
  file_id: string | null;
  file_name: string;
  folder_id: string | null;
  folder_name: string;
  previous_folder_id: string | null;
  reason: string | null;
  confidence: string | number | null;
  created_folder: boolean;
  undone: boolean;
  created_at: string;
};

export function serializeSortEvent(row: DbSortEventRow) {
  return {
    id: row.id,
    file_id: row.file_id,
    file_name: row.file_name,
    folder_id: row.folder_id,
    folder_name: row.folder_name,
    previous_folder_id: row.previous_folder_id,
    reason: row.reason,
    confidence: row.confidence === null ? null : Number(row.confidence),
    created_folder: Boolean(row.created_folder),
    undone: Boolean(row.undone),
    created_at: row.created_at,
  };
}
