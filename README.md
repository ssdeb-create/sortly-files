# Sortly — AI File Manager

AI-enabled file manager that reads file contents, creates topic folders automatically, detects duplicates, previews files inline, and protects PDFs/QR exports.

## Architecture (All Free Tiers, Fast Cold Starts)

- **Frontend + API (Vercel Hobby, `sin1` Singapore Fluid Compute):**
  - Static React + Vite + TanStack Router SPA served from global CDN edge (Mumbai `bom1`, etc.)
  - Same-origin serverless API at `/api/*` ([`api/index.ts`](./api/index.ts) wrapping [`backend/src/app.ts`](./backend/src/app.ts)) — eliminates Render's 30–60s idle sleep and avoids cross-origin CORS preflights
  - Pre-warms Neon Postgres via `/api/health?wake=1` on app load
  - Downscales images client-side (max 1024px JPEG) before AI classification/summarization
- **Database, Auth & Object Storage (Neon Free, `aws-ap-southeast-1` Singapore):**
  - **Lakebase Postgres:** `public.profiles`, `public.folders`, `public.files`, `public.sort_events` ([`db/migrations/0001_init.sql`](./db/migrations/0001_init.sql))
  - **Neon Auth (Managed Better Auth):** Email/password, email OTP/reset, Google OAuth
  - **Neon Object Storage:** Private S3-compatible `vault` bucket (5 GB free), direct browser presigned PUT/GET
- **Optional Standalone Node Backend (`backend/`):** Same Hono app also runs standalone via `backend/src/index.ts` and `render.yaml` if you ever want to host it on Render instead.

## Environment Variables (Vercel)

Frontend (public):
- `VITE_NEON_AUTH_URL` — Neon Auth branch base URL
- `VITE_API_URL` — Leave empty for same-origin Vercel Functions `/api/*`
- `VITE_ADSENSE_CLIENT`, `VITE_ADSENSE_SLOT_SIDEBAR`, `VITE_ADSENSE_SLOT_INGRID` (optional)

API Function (server-side):
- `DATABASE_URL` — Pooled Neon Postgres connection string
- `NEON_AUTH_BASE_URL` & `NEON_AUTH_JWKS_URL`
- `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `STORAGE_BUCKET`
- `GEMINI_API_KEY` (optional; free key from Google AI Studio) & `GEMINI_MODEL` (default `gemini-3.8-flash`)
- Or OpenAI-compatible fallback: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`

## Notes

- Without `GEMINI_API_KEY` (or `AI_*` vars), uploads still succeed and go into the `Unsorted` folder; adding the key in Vercel enables AI auto-sorting and summaries immediately.
- Phone SMS OTP from the earlier Supabase version was removed because Neon Managed Auth does not support phone-first signup without an external SMS webhook.
