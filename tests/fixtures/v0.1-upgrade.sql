-- Sanitized v0.1 data fixture. Schema is the 001 + 002 migrations applied by the test.
insert into users (id, email, password_hash)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'legacy@example.com', 'legacy-password-hash');

insert into sessions (id, user_id, token_hash, expires_at)
values ('abababab-abab-4bab-8bab-abababababab', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'legacy-session-hash', now() + interval '1 day');

insert into projects (id, public_id, slug, name, repo_url, repo_token, branch, scan_schedule_seconds)
values ('11111111-1111-4111-8111-111111111111', 4242, 'legacy-app', 'Legacy App',
        'https://github.com/example/legacy-app.git', 'legacy-repo-token-not-real', 'main', 3600);

insert into project_keys (project_id, public_key)
values ('11111111-1111-4111-8111-111111111111', 'legacy-public-key-fixture-0000000000');

insert into api_tokens (id, name, token_hash, project_id)
values ('12121212-1212-4121-8121-121212121212', 'legacy-ci', 'legacy-api-token-hash', '11111111-1111-4111-8111-111111111111');

insert into scans (id, project_id, trigger, status, commit_sha, ref, started_at, finished_at, scanner_versions, summary)
values ('22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'manual', 'done',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', now() - interval '5 minutes', now() - interval '4 minutes',
        '{"gitleaks":"8.30.1","trivy":"0.77.0","semgrep":"1.189.0"}',
        '{"total":2,"new":2,"fixed":0,"regressed":0,"ignored":0}');

insert into findings (id, project_id, fingerprint, category, scanner, rule_id, severity, title, file_path, line, status)
values
  ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111', 'fp-legacy-secret', 'secret', 'gitleaks', 'aws-access-token', 'critical', 'Legacy AWS key', 'src/config.ts', 3, 'open'),
  ('44444444-4444-4444-8444-444444444444', '11111111-1111-4111-8111-111111111111', 'fp-legacy-sast', 'sast', 'semgrep', 'evenfall.js-sql-concat', 'high', 'Legacy SQL concat', 'src/checkout.ts', 7, 'ignored');

insert into finding_ignores (id, project_id, rule_id, path_glob, reason, expires_at)
values ('55555555-5555-4555-8555-555555555555', '11111111-1111-4111-8111-111111111111', 'evenfall.js-sql-concat', 'src/*.ts', 'legacy waiver', now() + interval '1 day');

insert into error_issues (id, project_id, fingerprint, title, culprit, level, status, event_count, release_first, release_last, files)
values ('66666666-6666-4666-8666-666666666666', '11111111-1111-4111-8111-111111111111', 'fp-legacy-issue', 'TypeError: legacy crash',
        'checkout (src/checkout.ts)', 'error', 'unresolved', 1, 'legacy-app@1.0.0+aaaaaaaa', 'legacy-app@1.0.0+aaaaaaaa', '["src/checkout.ts"]'::jsonb);

insert into error_events (issue_id, project_id, event_id, release, environment, payload, processed_at)
values ('66666666-6666-4666-8666-666666666666', '11111111-1111-4111-8111-111111111111',
        '77777777-7777-4777-8777-777777777777', 'legacy-app@1.0.0+aaaaaaaa', 'production', '{"event_id":"77777777-7777-4777-8777-777777777777"}'::jsonb, now());

insert into alerts (id, project_id, name, type, target, events, secret)
values ('88888888-8888-4888-8888-888888888888', '11111111-1111-4111-8111-111111111111', 'legacy hook', 'webhook',
        'https://alerts.example.com/hook', '["finding.new_critical","issue.new"]'::jsonb, 'legacy-webhook-secret-not-real');

insert into alert_deliveries (alert_id, event_type, subject, body, status, attempts, sent_at)
values ('88888888-8888-4888-8888-888888888888', 'finding.new_critical', 'Legacy AWS key',
        '{"type":"finding.new_critical"}'::jsonb, 200, 1, now());

insert into settings (key, value) values ('retentionDays', '14'::jsonb);
