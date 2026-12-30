/**
 * The seeded flows move to otelcol-contrib 0.166.0, the catalog's new
 * default, from the pins they were seeded with: 0.162.0 for twelve of
 * migration 1700000000026's flows, and 0.159.0 for its
 * clickhouse-failover-gateway-s3-overflow and for 1700000000045's three and
 * 1700000000046's four. The catalog no longer offers 0.159.0 to 0.162.0:
 * before 0.161.0 an install's supervisor reported no configuration status,
 * and the offered set is 0.163.2 to 0.167.0.
 *
 *   * Only a flow still at its seeded pin moves: a pin an admin chose since
 *     stays, as does a flow an admin deleted (no row) or re-pointed to
 *     another distribution.
 *   * updated_at is left as it is: the move is the catalog's, as the seeding
 *     was, not an edit.
 *   * The flows table has no foreign key on collector_version (migration
 *     1700000000026), so this runs before the catalog's sync writes the
 *     0.166.0 row, as every migration does.
 *
 * `seededPinsUp` and `seededPinsDown` are exported for
 * flows.integration.test.ts, which runs them against its throwaway database;
 * `pinAfterMove` for loadSeededFlows (src/seeded-flows-migrations.ts), so
 * the tests and fixtures read each seeded flow as the migrations leave it.
 *
 * down puts each flow still at 0.166.0 back on its seeded pin.
 */

/** Each seeded flow's slug and the pin its migration seeded it with. */
const seededPins = [
  ["log-volume-cost-control", "0.162.0"],
  ["kubernetes-telemetry-stack", "0.162.0"],
  ["tail-sampling-keep-errors", "0.162.0"],
  ["metric-cardinality-firewall", "0.162.0"],
  ["host-fleet-monitoring", "0.162.0"],
  ["dual-ship-migration-bridge", "0.162.0"],
  ["pii-redaction-gateway", "0.162.0"],
  ["outage-proof-pipeline", "0.162.0"],
  ["otel-to-clickstack", "0.162.0"],
  ["llm-telemetry-gateway", "0.162.0"],
  ["datadog-to-elastic-migration-bridge", "0.162.0"],
  ["datadog-to-clickstack-migration-bridge", "0.162.0"],
  ["clickhouse-failover-gateway-s3-overflow", "0.159.0"],
  ["monitor-supabase", "0.159.0"],
  ["ship-otel-data-to-greptimedb", "0.159.0"],
  ["otel-to-serenedb", "0.159.0"],
  ["ship-otel-data-to-gigapipe", "0.159.0"],
  ["ship-otel-data-to-loki", "0.159.0"],
  ["ship-otel-data-to-kafka", "0.159.0"],
  ["ship-otel-data-to-s3", "0.159.0"],
];

const MOVED_TO = "0.166.0";

/** A seeded flow's pin once this migration has run: its seeded pin moves, any other stays. */
export const pinAfterMove = (slug, pin) =>
  seededPins.some(([seeded, seededPin]) => seeded === slug && seededPin === pin) ? MOVED_TO : pin;

/** The (slug, pin) pairs as SQL; every value is a constant above. */
const pairs = seededPins.map(([slug, pin]) => `('${slug}', '${pin}')`).join(",\n         ");

/** Each seeded flow still at its seeded pin, on 0.166.0. */
export const seededPinsUp = () => `
  update flows
     set collector_version = '${MOVED_TO}'
    from (values
         ${pairs}
         ) as seeded (slug, pin)
   where flows.slug = seeded.slug
     and flows.collector_distribution = 'otelcol-contrib'
     and flows.collector_version = seeded.pin;
`;

/** Each seeded flow still at 0.166.0, back on its seeded pin. */
export const seededPinsDown = () => `
  update flows
     set collector_version = seeded.pin
    from (values
         ${pairs}
         ) as seeded (slug, pin)
   where flows.slug = seeded.slug
     and flows.collector_distribution = 'otelcol-contrib'
     and flows.collector_version = '${MOVED_TO}';
`;

export const up = (pgm) => {
  pgm.sql(seededPinsUp());
};

export const down = (pgm) => {
  pgm.sql(seededPinsDown());
};
