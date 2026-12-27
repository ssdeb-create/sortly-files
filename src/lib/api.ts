// Empty string = same-origin `/api/*` (Vercel Fluid Compute Functions in sin1).
// Set VITE_API_URL only when pointing at an external backend host.
const RAW_API_URL = (import.meta.env["VITE_API_URL"] as string | undefined) ?? "";
export const API_URL = RAW_API_URL.trim().replace(/\/+$/, "");

export class ApiError extends Error {
  status: number;
  code?: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

type TokenGetter = () => Promise<string | null>;

let tokenGetter: TokenGetter = async () => null;

export function setAccessTokenGetter(fn: TokenGetter) {
  tokenGetter = fn;
}

let prewarmed = false;

/** Fire-and-forget ping so Vercel Function + Neon Postgres wake while the user signs in. */
export function prewarmBackend() {
  if (prewarmed || typeof window === "undefined") return;
  prewarmed = true;
  void fetch(`${API_URL}/api/health?wake=1`, { keepalive: true }).catch(() => {});
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    auth?: boolean;
  } = {},
): Promise<T> {
  const headers = new Headers();
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  if (options.auth !== false) {
    const token = await tokenGetter();
    if (!token) {
      throw new ApiError("You must be signed in to perform this action.", 401, "UNAUTHORIZED");
    }
    headers.set("Authorization", `Bearer ${token}`);
  }

  const init: RequestInit = {
    method: options.method ?? "GET",
    headers,
  };
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }

  const res = await fetch(`${API_URL}${path}`, init);

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? ((await res.json()) as Record<string, unknown>) : null;

  if (!res.ok) {
    const message =
      (payload && typeof payload["error"] === "string" && payload["error"]) ||
      `Request failed (${res.status})`;
    const code =
      payload && typeof payload["code"] === "string" ? payload["code"] : undefined;
    throw new ApiError(message, res.status, code);
  }

  return payload as T;
}
