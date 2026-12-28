-- Foto de capa: privada, enviada pelo administrador e vista só por quem tem conta ativa.
begin;
alter table public.settings add column cover_path text;
update storage.buckets set allowed_mime_types = array['image/jpeg','image/webp','image/png'] where id = 'fotos';
create policy bluff_capa_ler on storage.objects for select to authenticated using (
  bucket_id = 'fotos' and name like 'capa/%' and (select private.me()) is not null);
create policy bluff_capa_enviar on storage.objects for insert to authenticated with check (
  bucket_id = 'fotos' and name like 'capa/%' and (select private.is_admin()));
create function public.set_cover(p_path text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.need_admin();
  if p_path not like 'capa/%' then raise exception 'Imagem inválida.'; end if;
  update public.settings set cover_path = p_path where id = 1;
end $$;
revoke all on function public.set_cover(text) from public, anon, authenticated;
grant execute on function public.set_cover(text) to authenticated;
commit;
