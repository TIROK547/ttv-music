-- Keep one job and the existing Vault entries. Run only after verifying the API
-- accepts the configured bearer token and has its sync and S3 write credentials.
select cron.alter_job(
  (select jobid from cron.job where jobname in ('tynx-collector', 'ttv-music-collector')),
  schedule := '30 seconds', active := true,
  command := $job$
    select net.http_get(
      url := target.decrypted_secret,
      headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
      timeout_milliseconds := 125000
    )
    from vault.decrypted_secrets target cross join vault.decrypted_secrets secret
    where target.name = 'ttv_collector_url' and secret.name = 'ttv_collector_secret'
      and not exists (
        select 1 from pg_locks where locktype = 'advisory'
        and classid = 0 and objid = 672934609 and objsubid = 1 and granted
      )
      and (
        (extract(minute from now())::int % 10 = 0 and extract(second from now()) < 30)
        or exists (select from music.channel_checks where status = 'queued')
        or exists (select from music.media_deletions)
        or exists (
          select from music.channels c left join music.imports i using (generation)
          where c.status = 'approved' and (i.scan_at is null or i.scan_at <= now())
        )
        or exists (
          select from music.import_tracks t join music.channels c using (generation)
          where c.status = 'approved' and t.data->>'audio_url' is null and t.retry_at <= now()
        )
      );
  $job$
);
