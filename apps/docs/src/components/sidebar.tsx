import * as stylex from "@stylexjs/stylex";
import { useParams, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { DocsNav } from "#/components/docs-nav";
import type { Nav } from "#/components/docs-nav";
import { docLink, homeSlug } from "#/lib/links";
import { below, layout } from "#/styles/tokens.stylex";

interface SidebarProps {
  nav: Nav[];
}

const styles = stylex.create({
  sidebar: {
    display: {
      [below.lg]: "none",
      default: "flex",
    },
    flexDirection: "column",
    flexShrink: 0,
    height: "100dvh",
    marginInlineEnd: layout.columnGap,
    paddingBlockStart: layout.contentTop,
    position: "sticky",
    scrollbarWidth: "none",
    top: 0,
    width: layout.sidebarWidth,
  },
});

/** Loads the other pages in the background, the next one first, so opening them doesn't wait for the network. */
function usePagePreloads(nav: Nav[]) {
  const router = useRouter();
  const { slug: current = homeSlug } = useParams({ strict: false });

  useEffect(() => {
    const slugs = nav.flatMap(({ pages }) => pages.map(({ slug }) => slug));
    const index = slugs.indexOf(current);
    let stopped = false;

    async function preloadPages() {
      for (const slug of [
        ...slugs.slice(index + 1),
        ...slugs.slice(0, index),
      ]) {
        if (stopped) {
          return;
        }

        // oxlint-disable-next-line no-await-in-loop -- One at a time: more would slow down a click made while they load.
        await router.preloadRoute(docLink(slug));
      }
    }

    if (router.options.defaultPreload !== false) {
      void preloadPages();
    }

    return () => {
      stopped = true;
    };
  }, [current, nav, router]);
}

function Sidebar({ nav }: SidebarProps) {
  usePagePreloads(nav);

  return (
    <aside {...stylex.props(styles.sidebar)}>
      <DocsNav nav={nav} />
    </aside>
  );
}

export { Sidebar };
