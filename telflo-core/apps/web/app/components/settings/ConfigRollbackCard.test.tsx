import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { CONFIG_ROLLBACK_DESCRIPTIONS, CONFIG_ROLLBACK_LABELS, DEFAULT_USER_PREFERENCES, type ActiveOrganization, type OrganizationSettings } from "@telflo/contracts";
import * as apiClient from "~/lib/api-client.js";
import { ApiError } from "~/lib/api-client.js";
import { useUserStore } from "~/lib/stores/user-store.js";
import { useCurrentUser } from "~/lib/use-current-user.js";
import { ONLY_AN_ADMIN_WORDS, SETTINGS_LOAD_FAILED_MESSAGE } from "./PublicInstallLinksCard.js";
import {
  CONFIG_ROLLBACK_CHANGE_FAILED_MESSAGE,
  CONFIG_ROLLBACK_NOTE,
  CONFIG_ROLLBACK_TITLE,
  ConfigRollbackCard,
  configRollbackChangedMessage,
} from "./ConfigRollbackCard.js";

/*
 * Settings → Organization's "Configuration rollback": read for any member,
 * changed by an admin only, not optimistically.
 */

const ADMIN: ActiveOrganization = { id: "00000000-0000-4000-8000-000000000003", name: "Beta Team", type: "group", logoId: null, role: "admin" };
const CONTRIBUTOR: ActiveOrganization = { id: "00000000-0000-4000-8000-000000000004", name: "alpha", type: "group", logoId: null, role: "contributor" };

function seed(active: ActiveOrganization) {
  useUserStore.getState().setCurrent({
    user: { id: "00000000-0000-4000-8000-000000000001", email: "person@example.com" },
    organization: active,
    organizations: [ADMIN, CONTRIBUTOR],
    isProductAdmin: false,
    mayCreateOrganizations: true,
    preferences: DEFAULT_USER_PREFERENCES,
  });
}

/** A promise answered by hand. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const loader = vi.fn(() => null);

function renderCard() {
  // Keyed by the current organization, as the route renders it.
  function Page() {
    const id = useCurrentUser()?.organization.id ?? "";
    return <ConfigRollbackCard key={id} />;
  }
  const Stub = createRoutesStub([{ path: "/", Component: Page, loader, HydrateFallback: () => null }]);
  render(<Stub initialEntries={["/"]} />);
  return userEvent.setup();
}

const select = () => screen.getByRole("combobox", { name: CONFIG_ROLLBACK_TITLE });
const settings = (configRollback: OrganizationSettings["configRollback"]): OrganizationSettings => ({ publicInstallLinks: true, configRollback });

beforeEach(() => {
  vi.restoreAllMocks();
  loader.mockClear();
});

describe("ConfigRollbackCard", () => {
  it("exports its words verbatim", () => {
    expect(CONFIG_ROLLBACK_TITLE).toBe("Configuration rollback");
    expect(CONFIG_ROLLBACK_NOTE).toBe("Applies to fleets created from now on. A fleet's rollback mode can't be changed after it's created.");
    expect(configRollbackChangedMessage("no_rollback")).toBe("Configuration rollback set to No rollback.");
    expect(CONFIG_ROLLBACK_CHANGE_FAILED_MESSAGE).toBe("Failed to change configuration rollback");
  });

  it("shows an admin the note, the select with the three options and the mode's description; a change sends only configRollback and toasts", async () => {
    seed(ADMIN);
    const get = vi.spyOn(apiClient, "getOrganizationSettings").mockResolvedValue(settings("telflo_rollback"));
    const saved = held<OrganizationSettings>();
    const patch = vi.spyOn(apiClient, "updateOrganizationSettings").mockImplementation(() => saved.promise);
    const success = vi.spyOn(toast, "success");
    const user = renderCard();
    expect(await screen.findByRole("status")).toHaveTextContent("Loading…");
    await waitFor(() => expect(select()).toHaveTextContent(CONFIG_ROLLBACK_LABELS.telflo_rollback));
    expect(get).toHaveBeenCalledWith(ADMIN.id, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByText(CONFIG_ROLLBACK_NOTE)).toBeInTheDocument();
    expect(screen.getByText(CONFIG_ROLLBACK_DESCRIPTIONS.telflo_rollback)).toBeInTheDocument();
    expect(select()).toBeEnabled();
    expect(screen.queryByText(ONLY_AN_ADMIN_WORDS)).toBeNull();

    await user.click(select());
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Telflo rolls back",
      "No rollback",
      "Supervisor rolls back",
    ]);
    await user.click(screen.getByRole("option", { name: "No rollback" }));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith(ADMIN.id, { configRollback: "no_rollback" }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    // Not optimistic: the old value, disabled, until the API answers.
    expect(select()).toHaveTextContent("Telflo rolls back");
    expect(select()).toBeDisabled();
    await act(async () => saved.resolve(settings("no_rollback")));
    expect(select()).toHaveTextContent("No rollback");
    expect(select()).toBeEnabled();
    expect(screen.getByText(CONFIG_ROLLBACK_DESCRIPTIONS.no_rollback)).toBeInTheDocument();
    expect(success).toHaveBeenCalledWith("Configuration rollback set to No rollback.");
  });

  it("shows a member the select disabled with Only an admin can change this.; nothing sent", async () => {
    seed(CONTRIBUTOR);
    vi.spyOn(apiClient, "getOrganizationSettings").mockResolvedValue(settings("supervisor_rollback"));
    const patch = vi.spyOn(apiClient, "updateOrganizationSettings");
    const user = renderCard();
    await waitFor(() => expect(select()).toHaveTextContent("Supervisor rolls back"));
    expect(select()).toBeDisabled();
    expect(screen.getByText(ONLY_AN_ADMIN_WORDS)).toBeInTheDocument();
    expect(select()).toHaveAccessibleDescription(
      `${CONFIG_ROLLBACK_NOTE} ${CONFIG_ROLLBACK_DESCRIPTIONS.supervisor_rollback} ${ONLY_AN_ADMIN_WORDS}`,
    );
    await user.click(select());
    expect(patch).not.toHaveBeenCalled();
  });

  it("keeps the value on a refused change, toasting the API's words or the failed message; an admin's role gone revalidates the layout", async () => {
    seed(ADMIN);
    vi.spyOn(apiClient, "getOrganizationSettings").mockResolvedValue(settings("telflo_rollback"));
    const words = "Only an admin can change this organization.";
    vi.spyOn(apiClient, "updateOrganizationSettings").mockRejectedValueOnce(new ApiError("organization_admin_required", words, { status: 403 }));
    const error = vi.spyOn(toast, "error");
    const user = renderCard();
    await waitFor(() => expect(select()).toHaveTextContent("Telflo rolls back"));
    const loads = loader.mock.calls.length;
    await user.click(select());
    await user.click(screen.getByRole("option", { name: "No rollback" }));
    await waitFor(() => expect(error).toHaveBeenCalledWith(words));
    expect(select()).toHaveTextContent("Telflo rolls back");
    await waitFor(() => expect(loader.mock.calls.length).toBeGreaterThan(loads));

    vi.mocked(apiClient.updateOrganizationSettings).mockRejectedValueOnce(new Error("network"));
    await user.click(select());
    await user.click(screen.getByRole("option", { name: "Supervisor rolls back" }));
    await waitFor(() => expect(error).toHaveBeenLastCalledWith(CONFIG_ROLLBACK_CHANGE_FAILED_MESSAGE));
    expect(select()).toHaveTextContent("Telflo rolls back");
  });

  it('shows a failed read with "Try again", which reads again', async () => {
    seed(ADMIN);
    const get = vi.spyOn(apiClient, "getOrganizationSettings").mockRejectedValueOnce(new Error("network")).mockResolvedValue(settings("no_rollback"));
    const user = renderCard();
    expect(await screen.findByText(SETTINGS_LOAD_FAILED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(select()).toHaveTextContent("No rollback"));
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("drops an earlier organization's answer once another is current, reading the new one's", async () => {
    seed(ADMIN);
    const first = held<OrganizationSettings>();
    const get = vi
      .spyOn(apiClient, "getOrganizationSettings")
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(settings("no_rollback"));
    renderCard();
    await waitFor(() => expect(get).toHaveBeenCalledWith(ADMIN.id, expect.anything()));
    act(() => seed(CONTRIBUTOR));
    await waitFor(() => expect(get).toHaveBeenCalledWith(CONTRIBUTOR.id, expect.anything()));
    await waitFor(() => expect(select()).toHaveTextContent("No rollback"));
    await act(async () => first.resolve(settings("supervisor_rollback")));
    expect(select()).toHaveTextContent("No rollback");
    expect(select()).toBeDisabled();
  });
});
