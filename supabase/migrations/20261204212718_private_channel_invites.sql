alter table music.channels
    add column telegram_invite text,
    add column telegram_invite_digest bytea unique,
    add column telegram_channel_id bigint unique,
    add constraint channel_invite_source check (
        (telegram_invite_digest is null and telegram_invite is null and telegram_channel_id is null)
        or (
            telegram_invite_digest is not null
            and visibility = 'private' and owner_id is not null
            and (telegram_invite is null) <> (telegram_channel_id is null)
        )
    );
