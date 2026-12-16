-- Hot-path and foreign-key indexes found in PR review.
create index if not exists error_events_issue_received on error_events (issue_id, received_at desc);
create index if not exists scans_project_created on scans (project_id, created_at desc);
create index if not exists alert_deliveries_alert on alert_deliveries (alert_id);
