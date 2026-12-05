begin;

alter table music.users
    add column avatar_image bytea check (octet_length(avatar_image) <= 153600),
    add column avatar_revision text generated always as (encode(sha256(avatar_image), 'hex')) stored;
alter table music.channels
    add column avatar_image bytea check (octet_length(avatar_image) <= 153600),
    add column avatar_revision text generated always as (encode(sha256(avatar_image), 'hex')) stored;

create table music.imports (
    generation uuid primary key references music.channels (generation) on delete cascade,
    title text not null,
    photo_id bigint,
    photo_url text,
    archive_url text,
    archive_check_at timestamptz not null default now(),
    scan_at timestamptz not null default now(),
    scan_started timestamptz,
    scan_before bigint not null default 0
);

create table music.import_tracks (
    generation uuid not null references music.imports on delete cascade,
    id bigint not null,
    document_id bigint,
    data jsonb not null,
    seen_at timestamptz,
    requested_at timestamptz,
    retry_at timestamptz not null default now(),
    attempts int not null default 0,
    primary key (generation, id)
);
create index import_pending on music.import_tracks (requested_at desc nulls last, id desc)
    where data->>'audio_url' is null;

-- Archive and track rows belong to a generation, never to its replacement.
create function music.drop_retired_import() returns trigger
    language plpgsql set search_path to pg_catalog as $$
begin
    delete from music.imports where generation = old.generation;
    return new;
end;
$$;
create trigger drop_retired_import before update of generation on music.channels
    for each row when (old.generation is distinct from new.generation)
    execute function music.drop_retired_import();

do $$
begin
    if exists (select from pg_roles where rolname = 'ttv_sync') then
        grant select, insert, update, delete on music.imports, music.import_tracks to ttv_sync;
    end if;
    if exists (select from pg_roles where rolname = 'ttv_web') then
        grant select (avatar_image, avatar_revision), update (avatar_image) on music.users, music.channels to ttv_web;
        grant select on music.imports, music.import_tracks to ttv_web;
        grant update (requested_at, retry_at, attempts) on music.import_tracks to ttv_web;
        grant delete on music.imports to ttv_web;
    end if;
end
$$;

commit;
