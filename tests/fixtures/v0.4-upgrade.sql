-- Sanitized v0.4 data fixture. Schema is migrations 001-006 applied by the test.
insert into users (id, email, password_hash, role)
values ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner-v04@example.com', 'legacy-v04-password-hash', 'owner');

insert into sessions (id, user_id, token_hash, expires_at)
values ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'legacy-v04-session-hash', now() + interval '1 day');

insert into projects (id, public_id, slug, name, scan_schedule_seconds, gate_fail_on, access_mode)
values ('99999999-9999-4999-8999-999999999999', 5151, 'v04-app', 'v0.4 App', 3600, 'new:high', 'restricted');

insert into project_keys (project_id, public_key)
values ('99999999-9999-4999-8999-999999999999', 'legacy-v04-public-key-00000000');

insert into api_tokens (id, name, token_hash, project_id)
values ('12121212-1212-4121-8121-121212121213', 'v04-ci', 'legacy-v04-api-token-hash', '99999999-9999-4999-8999-999999999999');

insert into scan_targets (id, project_id, kind, name, repo_url, repo_token, branch, is_default)
values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', '99999999-9999-4999-8999-999999999999', 'git', 'repository',
   'https://github.com/example/v04-app.git', 'legacy-v04-repo-token-not-real', 'main', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', '99999999-9999-4999-8999-999999999999', 'image', 'web',
   'registry.example.com/v04-app:1.0', null, '1.0', false);

update scan_targets set image_ref = 'registry.example.com/v04-app:1.0', selector_kind = 'tag', selector_value = '1.0'
where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

insert into scans (id, project_id, target_id, trigger, status, commit_sha, ref, started_at, finished_at, scanner_versions, summary)
values ('22222222-2222-4222-8222-222222222223', '99999999-9999-4999-8999-999999999999',
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'manual', 'done', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'main',
        now() - interval '5 minutes', now() - interval '4 minutes',
        '{"gitleaks":"8.30.1","trivy":"0.77.0","semgrep":"1.189.0"}',
        '{"total":1,"new":1,"fixed":0,"regressed":0,"ignored":0}');

insert into findings (id, project_id, target_id, fingerprint, category, scanner, rule_id, severity, title, file_path, line, status)
values ('33333333-3333-4333-8333-333333333334', '99999999-9999-4999-8999-999999999999',
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'fp-v04-secret', 'secret', 'gitleaks', 'aws-access-token',
        'critical', 'v0.4 AWS key', 'src/config.ts', 3, 'open');

insert into error_issues (id, project_id, fingerprint, title, culprit, level, status, event_count, release_first, release_last, files)
values ('66666666-6666-4666-8666-666666666667', '99999999-9999-4999-8999-999999999999', 'fp-v04-issue',
        'TypeError: v0.4 crash', 'checkout (src/checkout.ts)', 'error', 'unresolved', 1,
        'v04-app@1.0.0+bbbbbbbb', 'v04-app@1.0.0+bbbbbbbb', '["src/checkout.ts"]'::jsonb);

insert into alerts (id, project_id, name, type, target, events, secret)
values ('f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0', '99999999-9999-4999-8999-999999999999', 'v0.4 hook', 'webhook',
        'https://alerts.example.com/v04-hook', '["finding.new_critical","issue.new"]'::jsonb, 'legacy-v04-webhook-secret-not-real');

insert into github_installations (id, installation_id, account_login, account_type, claimed_by, claimed_at)
values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 54821903, 'example-org', 'Organization',
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc', now());

insert into github_repositories (id, installation_id, project_id, repo_full_name, default_branch, mapped_by)
values ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        '99999999-9999-4999-8999-999999999999', 'example-org/v04-app', 'main',
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc');

insert into github_check_runs (id, project_id, repo_full_name, pr_number, head_sha, scan_id, check_run_id, status, conclusion, annotations_count)
values ('abababab-abab-4bab-8bab-abababababab', '99999999-9999-4999-8999-999999999999', 'example-org/v04-app', 42,
        'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '22222222-2222-4222-8222-222222222223', 7001, 'completed', 'failure', 1);

insert into github_webhook_deliveries (delivery_id, event)
values ('v04-fixture-delivery-1', 'pull_request');

insert into settings (key, value) values ('retentionDays', '14'::jsonb);
