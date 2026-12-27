-- Sortly Lakebase Postgres schema (migrated from Supabase migrations + profiles)
-- Auth users live in neon_auth."user" (id UUID) managed by Neon Auth (Better Auth).

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  display_name text,
  username text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.folders (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  color text NOT NULL DEFAULT 'slate',
  created_by_ai boolean NOT NULL DEFAULT false,
  parent_id uuid REFERENCES public.folders(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS folders_user_name_idx
  ON public.folders (user_id, lower(name));

CREATE TABLE IF NOT EXISTS public.files (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  folder_id uuid REFERENCES public.folders(id) ON DELETE SET NULL,
  name text NOT NULL,
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size bigint NOT NULL DEFAULT 0,
  storage_path text NOT NULL,
  summary text,
  tags text[] NOT NULL DEFAULT '{}',
  starred boolean NOT NULL DEFAULT false,
  trashed boolean NOT NULL DEFAULT false,
  trashed_at timestamptz,
  content_hash text,
  duplicate_of uuid REFERENCES public.files(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'upload',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS files_user_folder_idx
  ON public.files (user_id, folder_id);
CREATE INDEX IF NOT EXISTS files_user_hash_idx
  ON public.files (user_id, content_hash);
CREATE INDEX IF NOT EXISTS files_trashed_at_idx
  ON public.files (trashed_at);

CREATE TABLE IF NOT EXISTS public.sort_events (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  file_id uuid REFERENCES public.files(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  folder_id uuid REFERENCES public.folders(id) ON DELETE SET NULL,
  folder_name text NOT NULL,
  previous_folder_id uuid,
  reason text,
  confidence numeric,
  created_folder boolean NOT NULL DEFAULT false,
  undone boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sort_events_user_created_idx
  ON public.sort_events (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_touch ON public.profiles;
CREATE TRIGGER profiles_touch
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS folders_touch ON public.folders;
CREATE TRIGGER folders_touch
  BEFORE UPDATE ON public.folders
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

DROP TRIGGER IF EXISTS files_touch ON public.files;
CREATE TRIGGER files_touch
  BEFORE UPDATE ON public.files
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
