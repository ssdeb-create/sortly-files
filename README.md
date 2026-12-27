# Sortly — AI File Manager

AI-enabled file manager that reads file contents, creates topic folders automatically, detects duplicates, previews files inline, and protects PDFs/QR exports.

## Architecture (All Free Tiers)

- **Frontend (Vercel Hobby):** React + Vite + TanStack Router SPA (`vercel.json`)
- **Backend API (Render Free, Singapore):** Node.js + Hono + TypeScript (`backend/`)
  - Verifies Neon Auth EdDSA JWTs via JWKS
  - Issues presigned S3 upload/download URLs for Neon Object Storage (zero file bytes buffered in Render)
  - Runs AI classification & summarization server-side (Google Gemini free tier or any OpenAI-compatible provider)
- **Database, Auth & Object Storage (Neon Free, `aws-ap-southeast-1`):**
  - **Lakebase Postgres:** `public.profiles`, `public.folders`, `public.files`, `public.sort_events` (`db/migrations/0001_init.sql`)
  - **Neon Auth (Managed Better Auth):** Email/password, email OTP/reset, Google OAuth
  - **Neon Object Storage:** Private S3-compatible `vault` bucket (5 GB free)

## Environment Variables

### Frontend (Vercel / `.env.local`)
See [`.env.example`](./.env.example):
- `VITE_API_URL` — Render backend base URL (no trailing slash)
- `VITE_NEON_AUTH_URL` — Neon Auth branch base URL
- `VITE_ADSENSE_CLIENT`, `VITE_ADSENSE_SLOT_SIDEBAR`, `VITE_ADSENSE_SLOT_INGRID` (optional)

### Backend (Render / `backend/.env`)
See [`backend/.env.example`](./backend/.env.example):
- `ALLOWED_ORIGINS` — Comma-separated allowed browser origins (e.g. your Vercel URL)
- `DATABASE_URL` — Pooled Neon Postgres connection string
- `NEON_AUTH_BASE_URL` & `NEON_AUTH_JWKS_URL`
- `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `STORAGE_BUCKET`
- `GEMINI_API_KEY` (optional; free key from Google AI Studio) & `GEMINI_MODEL` (default `gemini-3.8-flash`)
- Or OpenAI-compatible fallback: `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`

## Local Development

```bash
# Backend
cd backend
npm install
npm run dev

# Frontend (repo root)
npm install
npm run dev
```

## Notes

- Without `GEMINI_API_KEY` (or `AI_*` vars), uploads still succeed and go into the `Unsorted` folder; adding the key in Render enables AI auto-sorting and summaries immediately.
- Phone SMS OTP from the earlier Supabase version was removed because Neon Managed Auth does not support phone-first signup without an external SMS webhook.
