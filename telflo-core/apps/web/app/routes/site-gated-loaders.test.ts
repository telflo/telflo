import { afterEach, describe, expect, it, vi } from "vitest";
import { loader as libraryLoader } from "./library.js";
import { loader as adminLibraryLoader } from "./product-admin/library.js";
import { loader as userFeedbackLoader } from "./product-admin/user-feedback.js";
import { loader as usersLoader } from "./product-admin/users.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** What `loader` threw, or "returned" when it didn't. */
function thrownBy(loader: () => unknown): unknown {
  try {
    loader();
  } catch (caught) {
    return caught;
  }
  return "returned";
}

/*
 * The pages a site switch turns off answer 404 from their server loader,
 * the switch read at request time; root's boundary shows the 404
 * (site-switches.e2e.ts). The pages behind
 * TELFLO_USER_FEEDBACK, TELFLO_LEARNING and TELFLO_USER_ADMIN: Product
 * admin › User Feedback; Learning (`/library`) and Product admin › Library;
 * Product admin › Users. Each a 404 with its switch unset, "" or "false"
 * (the open source's default), rendered with it "true". Product admin's
 * layout checks the flag beside them (product-admin.test.tsx).
 */
const SWITCHED = [
  ["/product-admin/user-feedback", "TELFLO_USER_FEEDBACK", userFeedbackLoader],
  ["/library", "TELFLO_LEARNING", libraryLoader],
  ["/product-admin/library", "TELFLO_LEARNING", adminLibraryLoader],
  ["/product-admin/users", "TELFLO_USER_ADMIN", usersLoader],
] as const;

describe.each(SWITCHED)("%s", (_page, variable, loader) => {
  it.each([undefined, "", "false"])(`is a 404 with ${variable} %s, the open source's default`, (value) => {
    vi.stubEnv(variable, value);
    const thrown = thrownBy(loader);

    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(404);
  });

  it(`renders with ${variable} "true"`, () => {
    vi.stubEnv(variable, "true");
    expect(thrownBy(loader)).toBe("returned");
    expect(loader()).toBeNull();
  });
});
