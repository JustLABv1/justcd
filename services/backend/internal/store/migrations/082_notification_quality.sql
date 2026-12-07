-- One occurrence produces one message. An event may also satisfy related subscriptions
-- (route_types), so merging approval into drift or failure into completion never hides it.
-- details holds allowlisted counters and enum codes only: never manifests, diffs or free text.
ALTER TABLE notification_events ADD COLUMN route_types JSONB NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(route_types)='array');
ALTER TABLE notification_events ADD COLUMN details JSONB NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(details)='object');
CREATE INDEX notification_events_application_type_idx ON notification_events(application_id,event_type,occurred_at DESC);

-- Health alerts follow a per-application state machine instead of every status change, so an
-- application oscillating between Degraded and Unknown/Progressing alerts once.
CREATE TABLE notification_health_state (
 application_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
 unhealthy BOOLEAN NOT NULL,
 alerted BOOLEAN NOT NULL DEFAULT FALSE,
 last_alert_at TIMESTAMPTZ
);
-- Applications that are already unhealthy were already reported; they announce recovery only.
INSERT INTO notification_health_state(application_id,unhealthy,alerted,last_alert_at)
SELECT id,TRUE,TRUE,NOW() FROM applications WHERE health_condition_status IN ('Degraded','Missing');

CREATE OR REPLACE FUNCTION notification_routes_to(destination TEXT, event TEXT) RETURNS BOOLEAN LANGUAGE SQL VOLATILE AS $$
 SELECT COALESCE((SELECT d.enabled AND d.workspace_id=e.workspace_id
 AND COALESCE(p.mode,'inherit')<>'disabled'
 AND CASE WHEN p.mode='custom' THEN p.destination_ids ? d.id
  AND (p.events ? e.event_type OR p.events ?| ARRAY(SELECT jsonb_array_elements_text(e.route_types)))
 ELSE d.events ? e.event_type OR d.events ?| ARRAY(SELECT jsonb_array_elements_text(e.route_types)) END
 -- A recovery closes an error alert and reaches every destination that received it.
 AND CASE WHEN e.event_type='recovered' THEN 3 ELSE CASE e.severity WHEN 'error' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END END
 >= CASE CASE WHEN p.mode='custom' THEN p.minimum_severity ELSE d.minimum_severity END WHEN 'error' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END
 FROM notification_destinations d CROSS JOIN notification_events e
 LEFT JOIN application_notification_policies p ON p.application_id=e.application_id
 WHERE d.id=destination AND e.id=event),FALSE);
$$;

CREATE OR REPLACE FUNCTION capture_notification_event() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
 workspace TEXT; app TEXT; kind TEXT; severity TEXT := 'info'; routes JSONB := '[]'; info JSONB := '{}';
 changes INTEGER; previous TEXT; state notification_health_state%ROWTYPE; was_unhealthy BOOLEAN;
BEGIN
 IF TG_TABLE_NAME='plans' THEN
  app:=NEW.application_id;
  changes:=jsonb_array_length(CASE WHEN jsonb_typeof(NEW.changes)='array' THEN NEW.changes ELSE '[]'::jsonb END);
  IF NEW.status='current' AND changes>0 THEN
   -- Plans expire and are recreated while drift persists. Only a changed plan is news.
   SELECT digest INTO previous FROM plans WHERE application_id=app AND id<>NEW.id ORDER BY created_at DESC LIMIT 1;
   IF previous IS DISTINCT FROM NEW.digest THEN
    info:=jsonb_build_object('changeCount',changes,'requiredApprovals',GREATEST(NEW.required_approvals,0));
    IF NEW.revision ~ '^[0-9a-f]{7,64}$' THEN info:=info||jsonb_build_object('revision',left(NEW.revision,12)); END IF;
    IF NEW.required_approvals>0 THEN
     kind:='approval_requested'; routes:='["drift"]';
    ELSE
     kind:='drift';
    END IF;
    severity:='warning';
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='operations' THEN
  app:=NEW.application_id;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('succeeded','failed','cancelled') THEN
   info:=jsonb_build_object('status',NEW.status,'operationType',CASE WHEN COALESCE(NEW.operation_type,'') ~ '^[a-z_]{1,32}$' THEN NEW.operation_type ELSE 'sync' END);
   IF NEW.operation_type='rollback' THEN
    kind:='rollback'; routes:=CASE WHEN NEW.status='failed' THEN '["operation_completed","sync_failed"]' ELSE '["operation_completed"]' END;
    severity:=CASE WHEN NEW.status='failed' THEN 'error' ELSE 'warning' END;
   ELSIF NEW.status='failed' THEN
    kind:='sync_failed'; routes:='["operation_completed"]'; severity:='error';
   ELSE
    kind:='operation_completed';
   END IF;
  END IF;
 ELSIF TG_TABLE_NAME='applications' THEN
  app:=NEW.id;
  IF NEW.health_condition_status IS DISTINCT FROM OLD.health_condition_status THEN
   info:=jsonb_build_object('healthStatus',NEW.health_condition_status);
   IF COALESCE(NEW.health_condition_reason,'') ~ '^[A-Za-z]{1,64}$' THEN info:=info||jsonb_build_object('healthReason',NEW.health_condition_reason); END IF;
   SELECT * INTO state FROM notification_health_state WHERE application_id=app FOR UPDATE;
   was_unhealthy:=COALESCE(state.unhealthy,FALSE);
   IF NEW.health_condition_status IN ('Degraded','Missing') AND NOT was_unhealthy THEN
    -- A cooldown absorbs Degraded/Healthy flapping; a suppressed alert also suppresses its recovery.
    IF state.last_alert_at IS NULL OR state.last_alert_at < NOW()-INTERVAL '30 minutes' THEN
     kind:='unhealthy'; severity:='error'; routes:='["unhealthy"]';
    END IF;
    INSERT INTO notification_health_state(application_id,unhealthy,alerted,last_alert_at)
    VALUES(app,TRUE,kind IS NOT NULL,CASE WHEN kind IS NOT NULL THEN NOW() ELSE state.last_alert_at END)
    ON CONFLICT(application_id) DO UPDATE SET unhealthy=TRUE,alerted=EXCLUDED.alerted,last_alert_at=EXCLUDED.last_alert_at;
   ELSIF NEW.health_condition_status='Healthy' AND was_unhealthy THEN
    IF state.alerted THEN kind:='recovered'; routes:='["unhealthy"]'; END IF;
    UPDATE notification_health_state SET unhealthy=FALSE,alerted=FALSE WHERE application_id=app;
   END IF;
  END IF;
 END IF;
 IF kind IS NOT NULL THEN
  SELECT workspace_id INTO workspace FROM applications WHERE id=app;
  INSERT INTO notification_events(id,workspace_id,application_id,resource_id,event_type,severity,route_types,details)
  VALUES(CASE WHEN TG_TABLE_NAME='applications' THEN md5(random()::text||clock_timestamp()::text) ELSE kind||':'||NEW.id END,workspace,app,NEW.id,kind,severity,routes,info)
  ON CONFLICT(id) DO NOTHING;
 END IF;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 -- Notification persistence is best effort; never fail a deployment transaction.
 RAISE WARNING 'JustCD notification capture failed (SQLSTATE %)', SQLSTATE;
 RETURN NEW;
END $$;
