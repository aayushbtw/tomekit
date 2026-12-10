import { createFileRoute } from "@tanstack/react-router";

import { markdownResponse } from "#/lib/markdown-pages";

export const Route = createFileRoute("/$slug/index.md")({
  server: {
    handlers: {
      GET: async ({ params }) => await markdownResponse(params.slug),
    },
  },
});
