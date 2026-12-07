begin;

alter table music.users
    add column pending_email text,
    add column active_seconds bigint not null default 0,
    add column last_active_at timestamptz;

alter table music.channels
    add column requested_by uuid references music.users on delete set null;
create index on music.channels (requested_by) where requested_by is not null;
update music.channels set requested_by = owner_id where status in ('pending', 'rejected');

alter table music.follows add column notify_since timestamptz;
create index on music.follows (channel_id) where notify_since is not null;
create index on music.favorites (channel_id, track_id);

create table music.notifications (
    id bigint generated always as identity primary key,
    user_id uuid not null references music.users on delete cascade,
    channel_id text not null references music.channels on delete cascade,
    generation uuid not null,
    track_id bigint not null default 0 check (track_id >= 0),
    title text not null,
    created_at timestamptz not null default now(),
    read_at timestamptz,
    unique (user_id, generation, track_id)
);
create index on music.notifications (user_id, id desc);
create index on music.notifications (channel_id);

create table music.channel_checks (
    channel_id text primary key references music.channels on delete cascade,
    job_id uuid not null default gen_random_uuid(),
    status text not null default 'queued' check (status in ('queued', 'complete', 'failed')),
    offset_id bigint not null default 0,
    tracks bigint not null default 0,
    seconds bigint not null default 0,
    bytes bigint not null default 0,
    missing_duration bigint not null default 0,
    error text,
    updated_at timestamptz not null default now()
);
create index on music.channel_checks (updated_at) where status = 'queued';

do $$
begin
    if exists (select from pg_roles where rolname = 'ttv_web') then
        grant select (pending_email, active_seconds, last_active_at), insert (pending_email),
            update (pending_email, active_seconds, last_active_at) on music.users to ttv_web;
        grant select (requested_by), insert (requested_by) on music.channels to ttv_web;
        grant select (notify_since), update (notify_since) on music.follows to ttv_web;
        grant select, insert, update (read_at) on music.notifications to ttv_web;
        grant usage on sequence music.notifications_id_seq to ttv_web;
        grant select, insert, update on music.channel_checks to ttv_web;
    end if;
    if exists (select from pg_roles where rolname = 'ttv_sync') then
        grant select (owner_id, visibility) on music.channels to ttv_sync;
        grant select (user_id, channel_id, invited, notify_since) on music.follows to ttv_sync;
        grant insert on music.notifications to ttv_sync;
        grant usage on sequence music.notifications_id_seq to ttv_sync;
        grant select, update on music.channel_checks to ttv_sync;
    end if;
end
$$;

commit;
