begin;

alter table music.channels add column follow_invite_hash bytea unique;
alter table music.follows add column invited boolean not null default false;

create table music.blacklist (
    user_id uuid not null references music.users on delete cascade,
    kind text not null check (kind in ('track', 'artist')),
    key text not null check (length(key) between 1 and 500),
    label text not null check (length(label) between 1 and 500),
    primary key (user_id, kind, key)
);

create or replace function music.channel_changed() returns trigger
    language plpgsql set search_path to pg_catalog as $$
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
    if new.status is distinct from old.status or new.visibility is distinct from old.visibility
       or new.owner_id is distinct from old.owner_id then
        update music.channels set follow_invite_hash = null where id = new.id and follow_invite_hash is not null;
    end if;
    if new.status <> 'approved' or new.visibility = 'private' then
        delete from music.follows where channel_id = new.id and
            (new.status <> 'approved' or (user_id is distinct from new.owner_id and not invited));
        delete from music.favorites favorite where channel_id = new.id and
            (new.status <> 'approved' or (user_id is distinct from new.owner_id and not exists (
                select from music.follows f where f.user_id = favorite.user_id and f.channel_id = new.id and f.invited
            )));
    end if;
    return new;
end;
$$;

do $$
begin
    if exists (select from pg_roles where rolname = 'ttv_web') then
        grant select (follow_invite_hash), update (follow_invite_hash) on music.channels to ttv_web;
        grant select (invited), insert (invited), update (invited) on music.follows to ttv_web;
        grant select, insert, delete on music.blacklist to ttv_web;
    end if;
end;
$$;

commit;
