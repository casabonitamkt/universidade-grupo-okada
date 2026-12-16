-- Observação livre da Muse em cada anúncio da Global (motivo de pausa,
-- contexto de revalidação etc.), exibida no CRM Master junto ao registro.
-- Aplicada em 16/12/2026 via Supabase Management API, junto do endpoint
-- autenticado /api/muse-global-ads (escrita restrita a public.gdv_listings).
alter table public.gdv_listings
  add column if not exists note text check (note is null or length(note) <= 2000);
