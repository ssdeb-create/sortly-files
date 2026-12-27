function optionalEnv(name: string): string | undefined {
  const val = process.env[name]?.trim();
  return val ? val : undefined;
}

function parseOrigins(raw: string | undefined): string[] {
  const defaults = [
    "https://sortly-files.vercel.app",
    "http://localhost:5173",
    "http://localhost:4173",
  ];
  if (!raw) return defaults;
  const parsed = raw
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return parsed.length > 0 ? [...new Set([...parsed, "https://sortly-files.vercel.app"])] : defaults;
}

const neonAuthBaseUrl = optionalEnv("NEON_AUTH_BASE_URL")?.replace(/\/+$/, "");

export const config = {
  port: Number(optionalEnv("PORT") ?? "8080") || 8080,
  allowedOrigins: parseOrigins(optionalEnv("ALLOWED_ORIGINS")),
  databaseUrl: optionalEnv("DATABASE_URL"),
  neonAuthBaseUrl,
  neonAuthJwksUrl:
    optionalEnv("NEON_AUTH_JWKS_URL") ??
    (neonAuthBaseUrl ? `${neonAuthBaseUrl}/.well-known/jwks.json` : undefined),
  neonAuthOrigin: neonAuthBaseUrl ? new URL(neonAuthBaseUrl).origin : undefined,
  s3Endpoint: optionalEnv("AWS_ENDPOINT_URL_S3"),
  s3Region: optionalEnv("AWS_REGION") ?? "ap-southeast-1",
  s3AccessKeyId: optionalEnv("AWS_ACCESS_KEY_ID"),
  s3SecretAccessKey: optionalEnv("AWS_SECRET_ACCESS_KEY"),
  storageBucket: optionalEnv("STORAGE_BUCKET") ?? "vault",
  geminiApiKey: optionalEnv("GEMINI_API_KEY"),
  geminiModel: optionalEnv("GEMINI_MODEL") ?? "gemini-3.8-flash",
  aiBaseUrl: optionalEnv("AI_BASE_URL")?.replace(/\/+$/, ""),
  aiApiKey: optionalEnv("AI_API_KEY"),
  aiModel: optionalEnv("AI_MODEL"),
};

export function aiMode(): "gemini" | "openai-compatible" | "unconfigured" {
  if (config.geminiApiKey) return "gemini";
  if (config.aiApiKey && config.aiBaseUrl && config.aiModel) return "openai-compatible";
  return "unconfigured";
}
