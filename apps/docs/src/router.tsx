import { createRouter as createTanStackRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createTanStackRouter({
    defaultPreload:
      navigator.connection?.saveData === true ? false : "viewport",
    // A page only changes with a deploy, and a failed refetch replaces a loaded page with an error.
    defaultPreloadGcTime: Number.POSITIVE_INFINITY,
    defaultPreloadStaleTime: Number.POSITIVE_INFINITY,
    routeTree,
    scrollRestoration: true,
    // The site scrolls smoothly, so a new page would open mid-way and glide to its top.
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
