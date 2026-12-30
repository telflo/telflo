import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as apiClient from "~/lib/api-client.js";
import { GROUP_ID } from "~/test/configurations.js";
import { CHOOSER_FOOTER_NOTE, FleetTypeChooserDialog } from "./FleetTypeChooserDialog.js";

/*
 * The fleet-type chooser: no bridge card and no "Private Preview"
 * flags, one test says so.
 */

describe("FleetTypeChooserDialog", () => {
  it("renders both fleet-type boxes and a Cancel button", () => {
    render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} />);
    expect(screen.getByRole("dialog", { name: "Create a new fleet" })).toBeInTheDocument();
    expect(screen.getByText("Linux servers & VMs")).toBeInTheDocument();
    expect(screen.getByText("Kubernetes (Helm)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("offers no Operator bridge, no Private Preview flag, and no disabled card (every member, both types)", () => {
    render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} />);
    expect(screen.queryByText(/Operator bridge/)).toBeNull();
    expect(screen.queryByText("Private Preview")).toBeNull();
    const cards = screen.getAllByRole("button").filter((button) => button.textContent !== "Cancel" && button.textContent !== "Close");
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toBeEnabled();
      expect(card).not.toHaveAttribute("title");
      expect(card).not.toHaveAttribute("aria-label");
    }
  });

  it("calls onSelect with server for the Linux card", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={onSelect} />);
    await user.click(screen.getByText("Linux servers & VMs"));
    expect(onSelect).toHaveBeenCalledWith("server");
  });

  it("offers and selects the kubernetes-supervisor fleet type", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={onSelect} />);
    await user.click(screen.getByText("Kubernetes (Helm)"));
    expect(onSelect).toHaveBeenCalledWith("kubernetes-supervisor");
  });

  it("marks no option recommended, and the footer says to start with Helm, without the bridge", () => {
    render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: /Kubernetes \(Helm\)/ })).not.toHaveTextContent(/recommended/i);
    expect(screen.getByRole("button", { name: /Linux servers & VMs/ })).not.toHaveTextContent(/recommended/i);
    expect(screen.getByText(/start with Helm/)).toHaveTextContent(CHOOSER_FOOTER_NOTE);
    expect(CHOOSER_FOOTER_NOTE).toBe(
      "Not sure? On Kubernetes, start with Helm. You can run several fleets side by side, one per environment or cluster.",
    );
  });

  describe("the rollback mode the new fleet will take", () => {
    afterEach(() => vi.restoreAllMocks());
    const MODE_LINE = /^Rollback: /;

    it("says it at the footer's left, read from the organization's settings at the opening", async () => {
      const read = vi.spyOn(apiClient, "getOrganizationSettings").mockResolvedValue({ publicInstallLinks: true, configRollback: "supervisor_rollback" });
      render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} organizationId={GROUP_ID} />);
      const line = await screen.findByText("Rollback: Supervisor rolls back (your organization's setting)");
      // In the footer, before Cancel: the left side.
      expect(line.nextElementSibling).toBe(screen.getByRole("button", { name: "Cancel" }));
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]![0]).toBe(GROUP_ID);
    });

    it("says nothing while the read is pending, or after it fails", async () => {
      const read = vi.spyOn(apiClient, "getOrganizationSettings").mockImplementation(() => new Promise(() => undefined));
      const { unmount } = render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} organizationId={GROUP_ID} />);
      expect(screen.queryByText(MODE_LINE)).toBeNull();
      unmount();
      read.mockRejectedValue(new Error("down"));
      render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} organizationId={GROUP_ID} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      expect(screen.queryByText(MODE_LINE)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("reads nothing, and says nothing, without an organization", () => {
      const read = vi.spyOn(apiClient, "getOrganizationSettings");
      render(<FleetTypeChooserDialog open onOpenChange={() => {}} onSelect={() => {}} />);
      expect(read).not.toHaveBeenCalled();
      expect(screen.queryByText(MODE_LINE)).toBeNull();
    });
  });

  it("Cancel closes the dialog", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<FleetTypeChooserDialog open onOpenChange={onOpenChange} onSelect={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
