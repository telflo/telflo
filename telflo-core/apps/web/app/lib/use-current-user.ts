import { useRouteLoaderData } from "react-router";
import { useUserStore, type StoredCurrentUser } from "~/lib/stores/user-store.js";
import type { AppLayoutData } from "~/routes/app-layout.js";

/**
 * The signed-in user, for the sidebar and the signed-in pages. The store is
 * seeded from the layout loader in an effect, which never runs during server
 * rendering (the store is a module singleton, so writing it on the server
 * would leak one request's user into another's). Until then — on the server
 * and in the hydrating render — the layout's loader data stands in, so the
 * page is in the server-rendered markup and hydration matches it.
 */
export function useCurrentUser(): StoredCurrentUser | null {
  const stored = useUserStore((state) => state.current);
  const loaded = useRouteLoaderData<AppLayoutData>("routes/app-layout");
  const fromLoader = loaded?.status === "signed_in" ? loaded.currentUser : null;
  return stored ?? fromLoader;
}
