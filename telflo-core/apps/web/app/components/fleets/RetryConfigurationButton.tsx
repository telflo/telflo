import { useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { toast } from "sonner";
import { Button } from "~/components/ui/button.js";
import { abortAfter } from "~/lib/abort-after.js";
import { ApiError, isSessionEnded, retryCollector } from "~/lib/api-client.js";
import { isOrganizationGone, isTermsAcceptanceRequired, useStillCurrent } from "~/lib/configurations.js";
import { FLEET_WRITE_TIMEOUT_MS, fleetRefusalMessage } from "~/lib/fleets.js";

/*
 * "Retry configuration", in the collector details' Configuration row for a
 * rolled back or failed collector. One click sends the retry, with no
 * confirmation; the button is disabled while it runs, so a double click sends
 * once. The button keeps no state about the retry beyond that: after a success
 * or a 409 the host re-reads the collector (`onRetried`) and shows what the
 * server answers.
 *
 * - A 201 toasts the new version; a 409 `collector_not_retryable` toasts the
 *   API's words ("Nothing to retry: …"); both call `onRetried`.
 * - Any other failure toasts "Failed to retry the configuration" (the API's
 *   words for a fleet refusal, as the other collector writes).
 * - A session ended is silent; the organization's or the terms' refusal
 *   revalidates the layout. An answer after unmount, or for an organization
 *   no longer active, does nothing.
 * Toasts never carry a collector's or an organization's name.
 */

export const RETRY_CONFIGURATION_LABEL = "Retry configuration";
export const RETRY_FAILED_MESSAGE = "Failed to retry the configuration";

export function retryQueuedMessage(version: number): string {
  return `Retry queued: version ${version}. It goes out on the collector's next check-in.`;
}

export interface RetryConfigurationButtonProps {
  organizationId: string;
  fleetId: string;
  collectorId: string;
  /** After a retry was queued, or a 409: the host re-reads the collector. */
  onRetried: () => void;
}

export function RetryConfigurationButton({ organizationId, fleetId, collectorId, onRetried }: RetryConfigurationButtonProps) {
  const { revalidate } = useRevalidator();
  const isStillCurrent = useStillCurrent(organizationId);
  const [isRetrying, setIsRetrying] = useState(false);
  const retryingRef = useRef(false);

  const refused = (failure: unknown) => {
    if (isOrganizationGone(failure) || isTermsAcceptanceRequired(failure)) {
      void revalidate();
      return;
    }
    if (isSessionEnded(failure)) return;
    toast.error(fleetRefusalMessage(failure, RETRY_FAILED_MESSAGE));
    // A 409 means the server's state moved on: show it.
    if (failure instanceof ApiError && failure.code === "collector_not_retryable") onRetried();
  };

  const handleRetry = async () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setIsRetrying(true);
    const sentIn = organizationId;
    const guard = abortAfter(FLEET_WRITE_TIMEOUT_MS);
    let version: number;
    try {
      ({ version } = await retryCollector(sentIn, fleetId, collectorId, { signal: guard.signal }));
    } catch (failure) {
      retryingRef.current = false;
      if (isStillCurrent(sentIn)) {
        setIsRetrying(false);
        refused(failure);
      }
      return;
    } finally {
      guard.clear();
    }
    retryingRef.current = false;
    if (!isStillCurrent(sentIn)) return;
    setIsRetrying(false);
    toast.success(retryQueuedMessage(version));
    onRetried();
  };

  return (
    <Button type="button" variant="outline" size="sm" disabled={isRetrying} onClick={() => void handleRetry()}>
      {RETRY_CONFIGURATION_LABEL}
    </Button>
  );
}
