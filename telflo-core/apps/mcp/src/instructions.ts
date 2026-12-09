/** What the server tells a host at initialization: how Telflo's tools fit together. At most 60 lines (a test holds it). */
export const INSTRUCTIONS = `Telflo stores OpenTelemetry Collector configurations as numbered versions, validates
them on real collectors, runs pipeline tests in a sandbox, and sends published versions
to fleets of collectors. Every tool acts with the token this server was started with
(whoami says which): a read token can read, validate and lint, but not write.

The loop: find, read, edit, check, save, test, publish, assign.
1. Find the configuration (list_configurations) and read a version's YAML and the
   collector it is pinned to (get_configuration_version).
2. After editing, validate the YAML with configuration_id (validate_configuration), and
   lint_ottl after touching a transform, filter, routing or tail_sampling block.
3. Save it (push_configuration_version): target a draft's number to replace its text,
   or "new" for the next version. Read versionNumber from the result: never assume it.
4. Test the stored version (run_test with configuration_id).
5. Publish it (publish_configuration_version, or push with publish), then send it to
   a fleet's group (assign_version, naming the group and the version).

The collector a check runs on: explicit collector_version and distribution first, then
the pin of the configuration_id given, then the server's default. A YAML that belongs
to a stored configuration passes on the default collector and may still fail on its
own: always pass configuration_id for it.

Versions: published versions never change. A draft's text can be replaced; a new
version is added with target "new". Nothing is sent to a fleet until it is published
and assigned.

Tests (run_test): the spec is the telflo CLI's YAML format (signal, pipeline,
sample_text, rules); each rule is an OTTL assertion on what the pipeline emits, e.g.
  {context: log, quantifier: count, condition: "true", count: {operator: eq, value: 10}}
Include a count of everything as a control, proof the processor acted, and a record
that must pass through unchanged. A failed run and failed rules are results. A run
longer than wait_seconds answers ended false: poll get_test_run a few seconds apart.
Once a spec passes on a stored version, run it with rules "save" and that version's
number to keep its rules on the version's Validation tab.

Fleets: create_fleet makes a fleet whose Default group serves nothing; assign_version
sends a group a published version, both named (list_groups gives the group's id). Installing a collector is the person's to do, with
\`telflo fleet install\`: its command holds the fleet's credentials, so no tool returns it.

Errors name the way on (a tool or an argument). A 401 means the token expired or was
revoked: the person signs in again (telflo login) and restarts this server.`;
