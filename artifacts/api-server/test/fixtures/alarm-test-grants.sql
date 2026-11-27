-- PRIVATE DISPOSABLE CLUSTER ONLY. Apply after owner-created fixture objects.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
GRANT SELECT ON public.alarm_policies, public.alarm_rule_states,
  public.sensor_incidents, public.sensor_incident_transitions
  TO sedad_alarm_runtime_reader, sedad_alarm_runtime_writer;
GRANT INSERT ON public.alarm_policies, public.alarm_rule_states,
  public.sensor_incidents, public.sensor_incident_transitions TO sedad_alarm_runtime_writer;
GRANT UPDATE ON public.alarm_rule_states, public.sensor_incidents TO sedad_alarm_runtime_writer;
-- FOR SHARE needs UPDATE on at least one policy column. Approval fields and
-- configuration are NOT updateable. Approved rows reject even row_version edits.
GRANT UPDATE (row_version) ON public.alarm_policies TO sedad_alarm_runtime_writer;
-- All functions are SECURITY INVOKER: pure validation or non-bypassable guards,
-- never a privileged write/approval function. Trigger functions cannot be called
-- as ordinary SQL and no runtime role has TRIGGER/ownership privileges.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public
  TO sedad_alarm_runtime_reader, sedad_alarm_runtime_writer;
