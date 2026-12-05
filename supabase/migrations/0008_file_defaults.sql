-- =============================================================================
-- OmessengeR 2.0 — align file-sharing defaults (ADDITIVE / NON-DESTRUCTIVE)
-- Legacy databases created users.file_sharing_allowed with DEFAULT false even
-- though the intended schema (0001/0002) defaults to true. New accounts made
-- by the API explicitly set true, but any insert that omits the column (SQL
-- import, older client, future admin tooling) silently lost file sharing.
--
-- This only changes the default for FUTURE rows. It never flips an existing
-- account: an administrator's explicit per-user revocation must be preserved.
-- The Admin → Files "Enable file sharing" save repairs stale rows server-side.
-- =============================================================================

alter table public.users
  alter column file_sharing_allowed set default true;
