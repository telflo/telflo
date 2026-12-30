import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { toast } from "sonner";
import * as apiClient from "~/lib/api-client.js";
import { ApiError } from "~/lib/api-client.js";
import { GROUP_ID } from "~/test/configurations.js";
import { COLLECTOR_ID, FLEET_ID } from "~/test/fleets.js";
import {
  RETRY_CONFIGURATION_LABEL,
  RETRY_FAILED_MESSAGE,
  RetryConfigurationButton,
  retryQueuedMessage,
} from "./RetryConfigurationButton.js";

/*
 * "Retry configuration": one click sends one retry; the button is disabled while it runs.
 */

const NOTHING_TO_RETRY = "Nothing to retry: a retry may already be on its way, or publish a new version to try again.";

function held<Value>() {
  let release!: (value: Value) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<Value>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

function renderButton() {
  const onRetried = vi.fn();
  const loader = vi.fn(() => null);
  const Stub = createRoutesStub([
    {
      path: "/",
      Component: () => (
        <RetryConfigurationButton organizationId={GROUP_ID} fleetId={FLEET_ID} collectorId={COLLECTOR_ID} onRetried={onRetried} />
      ),
      loader,
      HydrateFallback: () => null,
    },
  ]);
  render(<Stub initialEntries={["/"]} />);
  return { user: userEvent.setup(), onRetried, loader };
}

const retryButton = () => screen.findByRole("button", { name: RETRY_CONFIGURATION_LABEL });

describe("RetryConfigurationButton", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("has its fixed words", () => {
    expect(RETRY_CONFIGURATION_LABEL).toBe("Retry configuration");
    expect(retryQueuedMessage(3)).toBe("Retry queued: version 3. It goes out on the collector's next check-in.");
    expect(RETRY_FAILED_MESSAGE).toBe("Failed to retry the configuration");
  });

  it("sends one retry per click, disabled while it runs, then toasts the queued version and calls onRetried", async () => {
    const answer = held<{ version: number }>();
    const spy = vi.spyOn(apiClient, "retryCollector").mockReturnValue(answer.promise);
    const success = vi.spyOn(toast, "success");
    const { user, onRetried } = renderButton();

    const button = await retryButton();
    await user.click(button);
    expect(button).toBeDisabled();
    await user.click(button);
    await user.click(button);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(GROUP_ID, FLEET_ID, COLLECTOR_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(onRetried).not.toHaveBeenCalled();

    answer.release({ version: 3 });
    await waitFor(() => expect(onRetried).toHaveBeenCalledTimes(1));
    expect(success).toHaveBeenCalledWith(retryQueuedMessage(3));
    expect(success).toHaveBeenCalledTimes(1);
    expect(button).toBeEnabled();
  });

  it("toasts the API's words on a 409 and calls onRetried", async () => {
    vi.spyOn(apiClient, "retryCollector").mockRejectedValue(
      new ApiError("collector_not_retryable", NOTHING_TO_RETRY, { status: 409 }),
    );
    const error = vi.spyOn(toast, "error");
    const { user, onRetried } = renderButton();

    await user.click(await retryButton());

    await waitFor(() => expect(onRetried).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith(NOTHING_TO_RETRY);
    expect(error).toHaveBeenCalledTimes(1);
    expect(await retryButton()).toBeEnabled();
  });

  it("toasts the failure words on a 500, without calling onRetried", async () => {
    vi.spyOn(apiClient, "retryCollector").mockRejectedValue(new ApiError("internal_error", "Boom.", { status: 500 }));
    const error = vi.spyOn(toast, "error");
    const { user, onRetried } = renderButton();

    await user.click(await retryButton());

    await waitFor(() => expect(error).toHaveBeenCalledWith(RETRY_FAILED_MESSAGE));
    expect(onRetried).not.toHaveBeenCalled();
    expect(await retryButton()).toBeEnabled();
  });

  it("says nothing when the session has ended", async () => {
    const spy = vi
      .spyOn(apiClient, "retryCollector")
      .mockRejectedValue(new ApiError("unauthenticated", "You need to sign in.", { status: 401 }));
    const error = vi.spyOn(toast, "error");
    const { user, onRetried } = renderButton();

    await user.click(await retryButton());

    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: RETRY_CONFIGURATION_LABEL })).toBeEnabled());
    expect(error).not.toHaveBeenCalled();
    expect(onRetried).not.toHaveBeenCalled();
  });

  it.each([
    ["the organization is gone", () => new ApiError("organization_not_found", "Organization not found.", { status: 404 })],
    [
      "the terms need accepting",
      () => new ApiError("terms_acceptance_required", "Accept the current Terms of Service to continue.", { status: 403 }),
    ],
  ])("revalidates the layout, with no toast, when %s", async (_why, failure) => {
    vi.spyOn(apiClient, "retryCollector").mockRejectedValue(failure());
    const error = vi.spyOn(toast, "error");
    const { user, onRetried, loader } = renderButton();
    const button = await retryButton();
    await waitFor(() => expect(loader).toHaveBeenCalled());
    const loads = loader.mock.calls.length;

    await user.click(button);

    await waitFor(() => expect(loader.mock.calls.length).toBe(loads + 1));
    expect(error).not.toHaveBeenCalled();
    expect(onRetried).not.toHaveBeenCalled();
  });
});
