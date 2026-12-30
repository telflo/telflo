import { useEffect, useState } from "react";
import type { FleetConfigRollback } from "@telflo/contracts";
import { abortAfter } from "~/lib/abort-after.js";
import { getOrganizationSettings } from "~/lib/api-client.js";
import { useStillCurrent } from "~/lib/configurations.js";
import { FLEET_READ_TIMEOUT_MS } from "~/lib/fleets.js";

/**
 * The organization's rollback mode, the one a new fleet takes: read from its
 * settings each time `open` turns true (10 s hang guard), null until the read
 * answers and when it fails, which says nothing (the mode line is a hint, and
 * a create never waits on it). An answer for an organization the person has
 * since left, or after the caller closed, is dropped.
 */
export function useOrganizationRollback(open: boolean, organizationId: string | null): FleetConfigRollback | null {
  const [rollback, setRollback] = useState<FleetConfigRollback | null>(null);
  // No organization means no read (the effect returns first); the guard needs a string all the same.
  const isStillCurrent = useStillCurrent(organizationId ?? "");

  useEffect(() => {
    if (!open || organizationId === null) return;
    const sentIn = organizationId;
    const guard = abortAfter(FLEET_READ_TIMEOUT_MS);
    let dropped = false;
    getOrganizationSettings(sentIn, { signal: guard.signal })
      .then(
        (settings) => {
          if (!dropped && isStillCurrent(sentIn)) setRollback(settings.configRollback);
        },
        () => undefined,
      )
      .finally(() => guard.clear());
    return () => {
      dropped = true;
      guard.abort();
    };
  }, [open, organizationId, isStillCurrent]);

  return rollback;
}
