import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LoopbackEndpointWarning, loopbackEndpointWords, type LoopbackInstallTarget } from "./LoopbackEndpointWarning.js";

/*
 * The warning on a loopback agent URL. Where each install dialog shows it is
 * in `InstallDialog.test.tsx` and `HelmInstallDialog.test.tsx`.
 */

const LOOPBACK = "http://localhost:51234/opamp/api/v1";

describe("LoopbackEndpointWarning", () => {
  it("names the URL, who can't reach it and the setting, as a note, for each install", () => {
    const unreachable: Record<LoopbackInstallTarget, string> = {
      helm: "Pods in Kubernetes can't reach it, even on the same machine",
      container: "A container can't reach it, even on the same machine",
      linux: "Only a collector installed directly on the machine Telflo runs on reaches it.",
    };
    for (const target of ["helm", "container", "linux"] as const) {
      const { unmount } = render(<LoopbackEndpointWarning endpoint={LOOPBACK} target={target} />);
      const note = screen.getByRole("note");
      expect(note).toHaveTextContent(loopbackEndpointWords(LOOPBACK, target));
      expect(note).toHaveTextContent(`The agent URL, ${LOOPBACK}, is the Telflo machine's own loopback.`);
      expect(note).toHaveTextContent(unreachable[target]);
      expect(note).toHaveTextContent("setup.sh's --agent-url");
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });

  it("shows nothing for an endpoint collectors can reach", () => {
    for (const endpoint of ["http://10.211.55.89:51234/opamp/api/v1", "wss://opamp.example.com/v1/opamp", "http://host.docker.internal:51234/opamp/api/v1"]) {
      const { container, unmount } = render(<LoopbackEndpointWarning endpoint={endpoint} target="helm" />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });
});
