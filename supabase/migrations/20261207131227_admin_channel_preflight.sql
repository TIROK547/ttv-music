begin;

alter table music.channel_checks
    drop constraint channel_checks_pkey,
    add primary key (job_id),
    alter column channel_id drop not null,
    add unique (channel_id),
    add column external_owner uuid unique references music.users on delete cascade,
    add column source_id text,
    add column source_invite text,
    add constraint channel_check_target check (
        (channel_id is not null and external_owner is null and source_id is null and source_invite is null)
        or (channel_id is null and external_owner is not null
            and (status <> 'queued' or (source_id is null) <> (source_invite is null)))
    );

commit;
