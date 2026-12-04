begin;

create schema music;
revoke all on schema music from public;

create table music.users (
    id uuid primary key default gen_random_uuid(),
    username text not null unique check (username ~ '^[a-z0-9_]{3,32}$'),
    password_hash text not null,
    display_name text not null default '' check (length(display_name) <= 60),
    email text,
    is_admin boolean not null default false,
    created_at timestamptz not null default now()
);

create table music.sessions (
    token_hash text primary key,
    user_id uuid not null references music.users on delete cascade,
    expires_at timestamptz not null
);
create index on music.sessions (user_id);

create table music.email_links (
    token_hash text primary key,
    user_id uuid not null references music.users on delete cascade,
    purpose text not null check (purpose in ('verify', 'reset')),
    email text not null,
    expires_at timestamptz not null,
    unique (user_id, purpose)
);

create table music.auth_limits (
    key text primary key,
    attempts int not null,
    expires_at timestamptz not null
);

create table music.channels (
    id text primary key check (id ~ '^[a-z0-9_]{1,64}$'),
    generation uuid not null unique default gen_random_uuid(),
    owner_id uuid references music.users on delete cascade,
    title text not null default '' check (length(title) <= 100),
    status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
    visibility text not null default 'public' check (visibility in ('public', 'private')),
    tier text not null default 'normal' check (tier in ('normal', 'featured')),
    check (visibility = 'public' or owner_id is not null)
);
create index on music.channels (owner_id);

create table music.follows (
    user_id uuid not null references music.users on delete cascade,
    channel_id text not null references music.channels on delete cascade,
    selected boolean not null default true,
    primary key (user_id, channel_id)
);
create index on music.follows (channel_id);

create table music.favorites (
    user_id uuid not null references music.users on delete cascade,
    channel_id text not null references music.channels on delete cascade,
    track_id bigint not null check (track_id > 0),
    primary key (user_id, channel_id, track_id)
);
create index on music.favorites (channel_id);

create table music.listening (
    user_id uuid not null references music.users on delete cascade,
    session_id text not null,
    started bigint not null,
    seconds double precision not null,
    activity jsonb not null,
    primary key (user_id, session_id)
);
create index on music.listening (user_id, started desc);

create table music.media_deletions (
    channel_id text not null,
    generation uuid primary key
);

create function music.channel_changed() returns trigger language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        if old.status = 'approved' then
            insert into music.media_deletions (channel_id, generation) values (old.id, old.generation);
        end if;
        return old;
    end if;
    if new.status <> 'approved' and old.status = 'approved' then
        insert into music.media_deletions (channel_id, generation) values (old.id, old.generation);
        update music.channels set generation = gen_random_uuid() where id = new.id;
    end if;
    if new.status <> 'approved' or new.visibility = 'private' then
        delete from music.follows where channel_id = new.id and
            (new.status <> 'approved' or user_id is distinct from new.owner_id);
        delete from music.favorites where channel_id = new.id and
            (new.status <> 'approved' or user_id is distinct from new.owner_id);
    end if;
    return new;
end;
$$;

create trigger channel_changed after update of status, visibility, owner_id or delete on music.channels
for each row execute function music.channel_changed();

commit;
