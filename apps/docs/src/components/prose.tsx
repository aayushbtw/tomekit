import * as stylex from "@stylexjs/stylex";
import { Markdown } from "@tanstack/markdown/react";
import type {
  MarkdownComponents,
  MarkdownProps,
} from "@tanstack/markdown/react";
import { Link } from "@tanstack/react-router";
import { createContext, use, useRef } from "react";
import type { ComponentPropsWithoutRef } from "react";

import { CodeFrame } from "#/components/code-frame";
import { CopyButton } from "#/components/copy-button";
import { FileIcon } from "#/components/file-icon";
import { Install } from "#/components/install";
import { highlightCode } from "#/lib/highlight";
import { isPageLink } from "#/lib/links";
import {
  borderWidths,
  colors,
  durations,
  fonts,
  fontSizes,
  layout,
  lineHeights,
  radii,
  shadows,
  space,
  tableRow,
  weights,
} from "#/styles/tokens.stylex";
import { typography } from "#/styles/typography";

interface ProseProps {
  body: MarkdownProps["children"];
}

const styles = stylex.create({
  a: {
    color: colors.textPrimary,
    textDecorationColor: {
      ":hover": colors.textPrimary,
      default: colors.borderStrong,
    },
    textDecorationLine: "underline",
    textUnderlineOffset: space.px2,
    transitionDuration: durations.fast,
    transitionProperty: "text-decoration-color",
  },
  blockquote: {
    borderInlineStartColor: colors.borderStrong,
    borderInlineStartStyle: "solid",
    borderInlineStartWidth: borderWidths.thick,
    color: colors.textMuted,
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
    paddingInlineStart: space.px16,
  },
  code: {
    borderRadius: radii.xs,
    boxShadow: shadows.raised,
    color: colors.textPrimary,
    fontFamily: fonts.mono,
    fontSize: fontSizes.xxs,
    paddingBlock: space.px2,
    paddingInline: space.px3,
    position: "relative",
    // Optical: lifts the smaller mono text onto the prose baseline.
    verticalAlign: "1.5px",
  },
  codeFrame: {
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px24,
    },
  },
  codeInPre: {
    display: "inline-block",
    fontFamily: fonts.mono,
    minWidth: "100%",
  },
  h2: {
    color: colors.textPrimary,
    fontVariationSettings: weights.emphasis,
    marginBlockEnd: space.px8,
    marginBlockStart: {
      ":first-child": 0,
      default: space.px24,
    },
    scrollMarginTop: layout.contentTop,
  },
  h3: {
    color: colors.textPrimary,
    fontVariationSettings: weights.bold,
    marginBlockEnd: space.px8,
    marginBlockStart: {
      ":first-child": 0,
      default: space.px16,
    },
    scrollMarginTop: layout.contentTop,
  },
  h4: {
    color: colors.textPrimary,
    fontVariationSettings: weights.semibold,
    marginBlockEnd: space.px8,
    marginBlockStart: {
      ":first-child": 0,
      default: space.px8,
    },
    scrollMarginTop: layout.contentTop,
  },
  hr: {
    borderBlockStartColor: colors.border,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: borderWidths.thin,
    marginBlock: space.px32,
  },
  img: {
    borderRadius: radii.md,
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
  },
  li: {
    "::marker": {
      color: colors.textFaint,
    },
    listStyle: "inherit",
    marginBlockEnd: space.px4,
  },
  ol: {
    listStyle: "decimal",
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
    paddingInlineStart: space.px20,
  },
  p: {
    lineHeight: lineHeights.base,
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
  },
  codeLabel: {
    alignItems: "center",
    display: "flex",
    gap: space.px8,
    minWidth: 0,
  },
  filename: {
    fontFamily: fonts.mono,
    fontSize: fontSizes.xs,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pre: {
    borderColor: colors.border,
    borderRadius: radii.md,
    borderStyle: "solid",
    borderWidth: borderWidths.thin,
    color: colors.textPrimary,
    overflowX: "auto",
    paddingBlock: space.px12,
    paddingInline: space.px16,
    scrollbarWidth: "none",
    whiteSpace: "pre",
  },
  prose: {
    color: colors.textSecondary,
    minWidth: 0,
  },
  strong: {
    color: colors.textPrimary,
    fontWeight: 600,
  },
  table: {
    borderCollapse: "separate",
    borderSpacing: 0,
    minWidth: "100%",
  },
  tableScroll: {
    borderRadius: radii.md,
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  td: {
    borderBlockEndColor: colors.borderSubtle,
    borderBlockEndStyle: "solid",
    borderBlockEndWidth: {
      [stylex.when.ancestor(":last-child", tableRow)]: 0,
      default: borderWidths.thin,
    },
    paddingBlock: space.px12,
    paddingInline: space.px16,
    textAlign: "start",
    whiteSpace: "nowrap",
  },
  th: {
    backgroundColor: colors.fillSubtle,
    borderEndEndRadius: {
      ":last-child": radii.md,
      default: 0,
    },
    borderEndStartRadius: {
      ":first-child": radii.md,
      default: 0,
    },
    borderStartEndRadius: {
      ":last-child": radii.md,
      default: 0,
    },
    borderStartStartRadius: {
      ":first-child": radii.md,
      default: 0,
    },
    color: colors.textMuted,
    fontVariationSettings: weights.emphasis,
    paddingBlock: space.px12,
    paddingInline: space.px16,
    textAlign: "start",
    whiteSpace: "nowrap",
  },
  ul: {
    listStyle: "disc",
    marginBlockEnd: {
      ":last-child": 0,
      default: space.px16,
    },
    paddingInlineStart: space.px20,
  },
});

// Otherwise a link to a parent page is marked as the current page.
const exactLink = { exact: true, includeHash: true };

// Inline `code` and the `code` inside a `pre` are the same element; only the inline one gets a box.
const InPre = createContext(false);

function Pre({
  "data-filename": filename,
  ...props
}: ComponentPropsWithoutRef<"pre"> & { "data-filename"?: string }) {
  const code = useRef<HTMLPreElement>(null);

  // Line numbers are CSS counters, so the text content is the source as written.
  function source() {
    return code.current?.textContent ?? "";
  }

  return (
    <CodeFrame
      header={
        filename === undefined ? null : (
          <span {...stylex.props(typography.xs, styles.codeLabel)}>
            <FileIcon />
            <span {...stylex.props(styles.filename)}>{filename}</span>
          </span>
        )
      }
      label="Copy code"
      style={styles.codeFrame}
      text={source}
    >
      <InPre value>
        <pre
          ref={code}
          {...props}
          {...stylex.props(typography.sm, styles.pre)}
        />
      </InPre>
    </CodeFrame>
  );
}

function Code(props: ComponentPropsWithoutRef<"code">) {
  const inPre = use(InPre);

  return (
    <code
      {...props}
      {...stylex.props(inPre ? styles.codeInPre : styles.code)}
    />
  );
}

interface CopyProps {
  /** The button's text, from the `label` attribute. */
  label?: string;
  /** What the button copies: the block's code, taken at build time. */
  text?: string;
}

// Copies text the page doesn't show, eg a prompt for an agent.
function Copy({ label = "Copy", text = "" }: CopyProps) {
  return (
    <div {...stylex.props(styles.codeFrame)}>
      <CopyButton label={label} text={() => text}>
        {label}
      </CopyButton>
    </div>
  );
}

function Table(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div {...stylex.props(styles.tableScroll)}>
      <table {...props} {...stylex.props(typography.base, styles.table)} />
    </div>
  );
}

function Anchor({ children, ...props }: ComponentPropsWithoutRef<"a">) {
  const { href } = props;

  // `props` must keep `href`: the router takes the hash from it, and would read `to` as one path.
  return href !== undefined && isPageLink(href) ? (
    <Link
      {...props}
      activeOptions={exactLink}
      to={href}
      {...stylex.props(styles.a)}
    >
      {children}
    </Link>
  ) : (
    <a {...props} {...stylex.props(styles.a)}>
      {children}
    </a>
  );
}

const components: MarkdownComponents = {
  a: Anchor,
  blockquote: (props) => (
    <blockquote {...props} {...stylex.props(styles.blockquote)} />
  ),
  code: Code,
  figcaption: () => null,
  // oxlint-disable-next-line react/jsx-no-useless-fragment -- Unwraps the figure: `children` may be a promise, which a component can't return bare.
  figure: (props) => <>{props.children}</>,
  h2: ({ children, ...props }) => (
    <h2 {...props} {...stylex.props(typography.lg, styles.h2)}>
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 {...props} {...stylex.props(typography.md, styles.h3)}>
      {children}
    </h3>
  ),
  h4: ({ children, ...props }) => (
    <h4 {...props} {...stylex.props(typography.base, styles.h4)}>
      {children}
    </h4>
  ),
  hr: (props) => <hr {...props} {...stylex.props(styles.hr)} />,
  img: ({ alt = "", ...props }) => (
    <img alt={alt} {...props} {...stylex.props(styles.img)} />
  ),
  li: (props) => <li {...props} {...stylex.props(styles.li)} />,
  "md-install": (props) => <Install {...props} style={styles.codeFrame} />,
  "md-copy": (props) => <Copy {...props} />,
  ol: (props) => <ol {...props} {...stylex.props(styles.ol)} />,
  p: (props) => <p {...props} {...stylex.props(styles.p)} />,
  pre: Pre,
  strong: (props) => <strong {...props} {...stylex.props(styles.strong)} />,
  table: Table,
  td: (props) => <td {...props} {...stylex.props(styles.td)} />,
  th: (props) => <th {...props} {...stylex.props(typography.sm, styles.th)} />,
  tr: (props) => <tr {...props} {...stylex.props(tableRow)} />,
  ul: (props) => <ul {...props} {...stylex.props(styles.ul)} />,
};

function Prose({ body }: ProseProps) {
  return (
    <div {...stylex.props(typography.base, styles.prose)}>
      <Markdown
        codeLineNumbers
        components={components}
        highlighter={highlightCode}
      >
        {body}
      </Markdown>
    </div>
  );
}

export { Prose };
