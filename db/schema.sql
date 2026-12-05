-- Run this once in Supabase Dashboard → SQL Editor → New query → Run.
-- Organization users sign in through Supabase Auth. No database password or service-role key is needed by NetraAI.

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('ngo','government','company','community','other')),
  email text not null unique,
  contact_name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.plantation_sites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  address text not null default '',
  tree_species text not null,
  planned_tree_count integer not null check (planned_tree_count between 1 and 1000000),
  duration_days integer not null check (duration_days between 1 and 3650),
  start_date date,
  notes text not null default '',
  status text not null default 'held' check (status in ('held','completed','released')),
  storage_path text,
  evidence_latitude double precision,
  evidence_longitude double precision,
  evidence_distance_m double precision,
  vegetation_sample_ratio double precision,
  reported_tree_count integer,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists plantation_sites_location_idx on public.plantation_sites(latitude,longitude);
create index if not exists plantation_sites_owner_idx on public.plantation_sites(organization_id,created_at desc);

create table if not exists public.site_connections (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.plantation_sites(id) on delete cascade,
  requester_organization_id uuid not null references public.organizations(id) on delete cascade,
  message text not null default '',
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now(),
  unique(site_id,requester_organization_id)
);

create table if not exists public.organization_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  requester_name text not null,
  requester_email text not null,
  request_type text not null check (request_type in ('contact','donation','site')),
  location_name text not null default '',
  latitude double precision,
  longitude double precision,
  message text not null,
  status text not null default 'pending' check (status in ('pending','contacted','closed')),
  created_at timestamptz not null default now()
);
create index if not exists organization_requests_owner_idx on public.organization_requests(organization_id,created_at desc);

create table if not exists public.plantation_gallery (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.plantation_sites(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  storage_path text not null,
  photo_kind text not null default 'growth' check (photo_kind in ('completion','growth')),
  created_at timestamptz not null default now()
);
create index if not exists plantation_gallery_site_idx on public.plantation_gallery(site_id,created_at desc);

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  organization text not null default '',
  message text not null,
  created_at timestamptz not null default now()
);

create or replace function public.create_organization_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.organizations(auth_user_id,name,kind,email,contact_name)
  values(new.id,
    coalesce(nullif(new.raw_user_meta_data->>'name',''), split_part(new.email,'@',1)),
    case when new.raw_user_meta_data->>'kind' in ('ngo','government','company','community','other') then new.raw_user_meta_data->>'kind' else 'other' end,
    new.email,
    coalesce(nullif(new.raw_user_meta_data->>'contact_name',''), split_part(new.email,'@',1)))
  on conflict(auth_user_id) do nothing;
  return new;
end; $$;
drop trigger if exists netraai_create_organization_profile on auth.users;
create trigger netraai_create_organization_profile after insert on auth.users
for each row execute function public.create_organization_profile();

create or replace function public.hold_plantation_site(
  p_name text,p_latitude double precision,p_longitude double precision,p_address text,
  p_tree_species text,p_planned_tree_count integer,p_duration_days integer,p_start_date date,p_notes text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare owner_id uuid; owner_name text; owner_kind text; held record; new_site public.plantation_sites;
begin
  if auth.uid() is null then raise exception 'Sign in to hold a site.' using errcode='42501'; end if;
  select id,name,kind into owner_id,owner_name,owner_kind from public.organizations where auth_user_id=auth.uid();
  if owner_id is null then raise exception 'No organization profile is linked to this account.'; end if;
  perform pg_advisory_xact_lock(71028491);
  for held in select latitude,longitude,name,organization_id from public.plantation_sites where status='held'
    and latitude between p_latitude-0.002 and p_latitude+0.002 and longitude between p_longitude-0.003 and p_longitude+0.003 loop
    if 6371000*2*asin(sqrt(power(sin(radians(held.latitude-p_latitude)/2),2)+cos(radians(p_latitude))*cos(radians(held.latitude))*power(sin(radians(held.longitude-p_longitude)/2),2))) <= 100 then
      raise exception 'This location is already held by another organization.' using errcode='23505';
    end if;
  end loop;
  insert into public.plantation_sites(organization_id,name,latitude,longitude,address,tree_species,planned_tree_count,duration_days,start_date,notes)
  values(owner_id,p_name,p_latitude,p_longitude,coalesce(p_address,''),p_tree_species,p_planned_tree_count,p_duration_days,p_start_date,coalesce(p_notes,'')) returning * into new_site;
  return to_jsonb(new_site)||jsonb_build_object('organization_id',owner_id,'organization_name',owner_name,'organization_kind',owner_kind);
end; $$;

create or replace function public.respond_site_connection(p_connection_id uuid,p_status text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare updated public.site_connections;
begin
  if p_status not in ('accepted','declined') then raise exception 'Choose accept or decline.'; end if;
  update public.site_connections c set status=p_status from public.plantation_sites s,public.organizations o
  where c.site_id=s.id and s.organization_id=o.id and o.auth_user_id=auth.uid() and c.id=p_connection_id returning c.* into updated;
  if updated.id is null then raise exception 'Connection request not found.'; end if;
  return to_jsonb(updated);
end; $$;

alter table public.organizations enable row level security;
alter table public.plantation_sites enable row level security;
alter table public.site_connections enable row level security;
alter table public.organization_requests enable row level security;
alter table public.plantation_gallery enable row level security;
alter table public.contact_messages enable row level security;

drop policy if exists organizations_public_read on public.organizations;
create policy organizations_public_read on public.organizations for select to anon,authenticated using (true);
drop policy if exists sites_public_read on public.plantation_sites;
create policy sites_public_read on public.plantation_sites for select to anon,authenticated using (status <> 'released');
drop policy if exists sites_owner_update on public.plantation_sites;
create policy sites_owner_update on public.plantation_sites for update to authenticated using (exists(select 1 from public.organizations o where o.id=organization_id and o.auth_user_id=auth.uid())) with check (exists(select 1 from public.organizations o where o.id=organization_id and o.auth_user_id=auth.uid()));
drop policy if exists connections_participant_read on public.site_connections;
create policy connections_participant_read on public.site_connections for select to authenticated using (
  exists(select 1 from public.organizations o where o.id=requester_organization_id and o.auth_user_id=auth.uid()) or
  exists(select 1 from public.plantation_sites s join public.organizations o on o.id=s.organization_id where s.id=site_id and o.auth_user_id=auth.uid()));
drop policy if exists connections_requester_insert on public.site_connections;
create policy connections_requester_insert on public.site_connections for insert to authenticated with check (exists(select 1 from public.organizations o where o.id=requester_organization_id and o.auth_user_id=auth.uid()));
drop policy if exists connections_owner_update on public.site_connections;
create policy connections_owner_update on public.site_connections for update to authenticated using (exists(select 1 from public.plantation_sites s join public.organizations o on o.id=s.organization_id where s.id=site_id and o.auth_user_id=auth.uid())) with check (exists(select 1 from public.plantation_sites s join public.organizations o on o.id=s.organization_id where s.id=site_id and o.auth_user_id=auth.uid()));
drop policy if exists requests_public_insert on public.organization_requests;
create policy requests_public_insert on public.organization_requests for insert to anon,authenticated with check (true);
drop policy if exists requests_owner_read on public.organization_requests;
create policy requests_owner_read on public.organization_requests for select to authenticated using (exists(select 1 from public.organizations o where o.id=organization_id and o.auth_user_id=auth.uid()));
drop policy if exists gallery_public_read on public.plantation_gallery;
create policy gallery_public_read on public.plantation_gallery for select to anon,authenticated using (true);
drop policy if exists gallery_owner_insert on public.plantation_gallery;
create policy gallery_owner_insert on public.plantation_gallery for insert to authenticated with check (exists(select 1 from public.organizations o where o.id=organization_id and o.auth_user_id=auth.uid()));
drop policy if exists contact_public_insert on public.contact_messages;
create policy contact_public_insert on public.contact_messages for insert to anon,authenticated with check (true);

grant select on public.organizations,public.plantation_sites,public.plantation_gallery to anon,authenticated;
grant select,insert,update on public.site_connections to authenticated;
grant select,insert on public.organization_requests to anon,authenticated;
grant insert on public.plantation_gallery to authenticated;
grant insert on public.contact_messages to anon,authenticated;
grant update on public.plantation_sites to authenticated;
grant execute on function public.hold_plantation_site(text,double precision,double precision,text,text,integer,integer,date,text) to authenticated;
grant execute on function public.respond_site_connection(uuid,text) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('plantation-gallery','plantation-gallery',true,6291456,array['image/jpeg','image/png','image/webp'])
on conflict(id) do update set public=true,file_size_limit=6291456,allowed_mime_types=array['image/jpeg','image/png','image/webp'];
drop policy if exists plantation_gallery_public_read on storage.objects;
create policy plantation_gallery_public_read on storage.objects for select to anon,authenticated using (bucket_id='plantation-gallery');
drop policy if exists plantation_gallery_owner_upload on storage.objects;
create policy plantation_gallery_owner_upload on storage.objects for insert to authenticated with check (bucket_id='plantation-gallery' and (storage.foldername(name))[1]=auth.uid()::text);
