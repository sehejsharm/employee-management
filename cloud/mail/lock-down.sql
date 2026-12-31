-- Mail Merge talks to its database directly. Nothing should reach these tables through Supabase's public
-- API, where the "authenticated_all_*" rules would let any signed-in user read and change everything.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', 'authenticated_all_' || t, t);
  end loop;
end $$;
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
