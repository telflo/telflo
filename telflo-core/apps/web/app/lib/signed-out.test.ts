import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * The one sign-out clean-up: PostHog reset.
 */

const analytics = vi.hoisted(() => ({ signedOutLocally: vi.fn() }));
vi.mock("~/lib/analytics.js", () => ({ signedOutLocally: analytics.signedOutLocally }));

const { signedOutInThisBrowser } = await import("./signed-out.js");

afterEach(() => {
  analytics.signedOutLocally.mockReset();
});

describe("signedOutInThisBrowser", () => {
  it("resets analytics", () => {
    signedOutInThisBrowser();
    expect(analytics.signedOutLocally).toHaveBeenCalledTimes(1);
  });
});
