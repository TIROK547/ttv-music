do $$
begin
    if exists (select from pg_roles where rolname = 'ttv_sync') then
        grant select (telegram_invite, telegram_channel_id, title),
              update (telegram_invite, telegram_channel_id, title)
        on music.channels to ttv_sync;
    end if;
end
$$;
