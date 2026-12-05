alter table music.channels
    drop constraint channel_invite_source,
    add constraint channel_invite_source check (
        (telegram_invite_digest is null and telegram_invite is null and telegram_channel_id is null)
        or (
            telegram_invite_digest is not null
            and owner_id is not null
            and (telegram_invite is null) <> (telegram_channel_id is null)
        )
    );
