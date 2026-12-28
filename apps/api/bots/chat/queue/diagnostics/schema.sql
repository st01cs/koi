alter table chat_jobs add column test_failure_reason text check (
  test_failure_reason is null or (
    message_id is null and status = 'failed' and
    test_failure_reason in ('network', 'startup', 'response', 'changed', 'runtime', 'timeout', 'denied', 'failed')
  )
);
