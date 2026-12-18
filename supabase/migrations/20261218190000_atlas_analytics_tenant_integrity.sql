-- Preserve the historical Analytics migration. A metric reference must belong
-- to the same organization as its dependent observation or alert rule.
-- Validate all existing rows; incompatible data must block the migration,
-- never be deleted, silently repaired, or accepted as NOT VALID.
begin;

alter table public.analytics_metric_definitions
  add constraint analytics_metrics_org_id_id_key unique (org_id, id);

alter table public.analytics_observations
  add constraint analytics_observations_org_metric_fkey
  foreign key (org_id, metric_id)
  references public.analytics_metric_definitions (org_id, id)
  on delete cascade;

alter table public.analytics_alert_rules
  add constraint analytics_alert_rules_org_metric_fkey
  foreign key (org_id, metric_id)
  references public.analytics_metric_definitions (org_id, id)
  on delete cascade;

-- Replace the redundant single-column references only after validation.
alter table public.analytics_observations
  drop constraint if exists analytics_observations_metric_id_fkey;
alter table public.analytics_alert_rules
  drop constraint if exists analytics_alert_rules_metric_id_fkey;

-- Observations already have an (org_id, metric_id, period_end) index.
create index idx_analytics_alert_rules_org_metric
  on public.analytics_alert_rules (org_id, metric_id);

commit;
