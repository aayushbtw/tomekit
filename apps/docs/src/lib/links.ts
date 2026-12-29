import { linkOptions } from "@tanstack/react-router";

/** The doc served at `/`, which has no `/$slug` URL of its own. */
const homeSlug = "getting-started";

function docLink(slug: string) {
  return slug === homeSlug
    ? linkOptions({ to: "/" })
    : linkOptions({ params: { slug }, to: "/$slug" });
}

/** Whether a link goes to a page of this site, not a file such as `/llms.txt` or another site. */
function isPageLink(href: string) {
  return /^\/(?!\/)[^.?#]*(?:#|$)/u.test(href);
}

export { docLink, homeSlug, isPageLink };
