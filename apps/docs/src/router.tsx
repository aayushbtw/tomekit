import { createRouter as createTanStackRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createTanStackRouter({
    // The site scrolls smoothly, so a new page would open mid-way and glide to its heading or its top.
    defaultHashScrollIntoView: { behavior: "instant" },
    defaultPreload: navigator.connection?.saveData === true ? false : "intent",
    // Five minutes, when the router also drops them: a tab left open then gets pages from a newer deploy.
    defaultPreloadStaleTime: 300_000,
    routeTree,
    scrollRestoration: true,
    scrollRestorationBehavior: "instant",
  });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

declare global {
  interface Navigator {
    /** Missing from TypeScript's DOM types, and from Firefox and Safari. */
    readonly connection?: { readonly saveData?: boolean };
  }
}
