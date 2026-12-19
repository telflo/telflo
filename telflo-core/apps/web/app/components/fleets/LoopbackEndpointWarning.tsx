import { AlertTriangle } from "lucide-react";
import { endpointIsLoopback } from "@telflo/contracts";

/** Where the collectors this dialog installs run. */
export type LoopbackInstallTarget = "helm" | "container" | "linux";

/** Who can't reach a loopback agent URL, for each install. */
const UNREACHABLE: Record<LoopbackInstallTarget, string> = {
  helm: "Pods in Kubernetes can't reach it, even on the same machine, so these collectors would run but never connect.",
  container: "A container can't reach it, even on the same machine, so this collector would run but never connect.",
  linux: "Only a collector installed directly on the machine Telflo runs on reaches it.",
};

/** The warning's words for an endpoint and a target, for the tests. */
export function loopbackEndpointWords(endpoint: string, target: LoopbackInstallTarget): string {
  return `The agent URL, ${endpoint}, is the Telflo machine's own loopback. ${UNREACHABLE[target]} Set it to an address your collectors reach (setup.sh's --agent-url).`;
}

/**
 * A warning when the install's agent endpoint is the server machine's
 * loopback (`endpointIsLoopback`), which collectors in Docker or Kubernetes,
 * or on another machine, can't reach. Nothing otherwise, so a dialog drops it
 * in unconditionally. A note, not an alert: it's there from the start, not a
 * change to announce.
 */
export function LoopbackEndpointWarning({ endpoint, target }: { endpoint: string; target: LoopbackInstallTarget }) {
  if (!endpointIsLoopback(endpoint)) return null;
  return (
    <div role="note" className="flex items-start gap-2 rounded-md border border-warn/25 bg-warn-soft p-3 text-[13px] text-warn">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="break-words">{loopbackEndpointWords(endpoint, target)}</p>
    </div>
  );
}
