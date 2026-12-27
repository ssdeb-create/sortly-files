import { createRemoteJWKSet, jwtVerify } from "jose";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { config } from "./config.js";

export type AuthUser = {
  id: string;
  email: string | null;
  name: string | null;
};

export type AppVariables = {
  user: AuthUser;
};

const uuidSchema = z.string().uuid();

let _jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

function getJwks() {
  if (!_jwks) {
    if (!config.neonAuthJwksUrl) {
      throw new Error("NEON_AUTH_JWKS_URL / NEON_AUTH_BASE_URL is not configured.");
    }
    _jwks = createRemoteJWKSet(new URL(config.neonAuthJwksUrl));
  }
  return _jwks;
}

export const requireAuth: MiddlewareHandler<{ Variables: AppVariables }> = async (c, next) => {
  const header = c.req.header("authorization");
  if (!header || !header.startsWith("Bearer ")) {
    return c.json({ error: "Unauthorized: missing Bearer token" }, 401);
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token || token.split(".").length !== 3) {
    return c.json({ error: "Unauthorized: invalid token format" }, 401);
  }

  if (!config.neonAuthOrigin) {
    return c.json({ error: "Server auth is not configured" }, 500);
  }

  try {
    const { payload } = await jwtVerify(token, getJwks(), {
      algorithms: ["EdDSA"],
      issuer: config.neonAuthOrigin,
      audience: config.neonAuthOrigin,
    });

    const parsedId = uuidSchema.safeParse(payload.sub);
    if (!parsedId.success) {
      return c.json({ error: "Unauthorized: invalid subject claim" }, 401);
    }

    c.set("user", {
      id: parsedId.data,
      email: typeof payload["email"] === "string" ? payload["email"] : null,
      name: typeof payload["name"] === "string" ? payload["name"] : null,
    });
    await next();
    return;
  } catch {
    return c.json({ error: "Unauthorized: invalid or expired token" }, 401);
  }
};
