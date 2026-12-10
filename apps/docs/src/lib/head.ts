import { site } from "#/lib/site";

interface PageHeadOptions {
  description?: string | undefined;
  pathname: string;
  title?: string | undefined;
}

/** Tags a page overrides from the root's defaults. Child meta wins over the root's by `name` or `property`. */
function pageHead({
  description = site.description,
  pathname,
  title,
}: PageHeadOptions) {
  // The home page says what tomekit is, so a search for the name and the product finds it.
  const fullTitle =
    title === undefined
      ? `${site.name}: ${site.description.replace(/\.$/u, "")}`
      : `${title} | ${site.name}`;

  const url = new URL(pathname, site.url).href;

  return {
    links: [{ href: url, rel: "canonical" }],
    meta: [
      ...(title === undefined ? [{ "script:ld+json": structuredData() }] : []),
      { title: fullTitle },
      { content: description, name: "description" },
      { content: fullTitle, property: "og:title" },
      { content: description, property: "og:description" },
      { content: url, property: "og:url" },
      { content: fullTitle, name: "twitter:title" },
      { content: description, name: "twitter:description" },
    ],
  };
}

/** schema.org data for the home page, so crawlers and agents read what tomekit is without parsing prose. */
function structuredData() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    author: { "@type": "Person", ...site.author },
    codeRepository: site.repository,
    description: site.description,
    license: `https://spdx.org/licenses/${site.license}.html`,
    name: site.name,
    programmingLanguage: "TypeScript",
    runtimePlatform: "Node.js",
    url: site.url,
    version: site.version,
  };
}

export { pageHead };
