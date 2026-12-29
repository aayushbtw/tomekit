import { describe, expect, it } from "vite-plus/test";

import { isPageLink } from "#/lib/links";

describe(isPageLink, () => {
  it.each([
    "/",
    "/transform",
    "/transform#images",
    "/api-tomekit/interfaces/Loader",
  ])("opens %s without a page load", (href) => {
    expect(isPageLink(href)).toBe(true);
  });

  it.each([
    "#images",
    "/errors/index.md",
    "/llms.txt",
    "/sitemap.xml",
    "//example.com",
    "https://example.com/transform",
    "mailto:hi@example.com",
  ])("leaves %s to the browser", (href) => {
    expect(isPageLink(href)).toBe(false);
  });
});
