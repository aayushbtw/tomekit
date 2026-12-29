const TOOLS = ["tomekit", "content-collections", "velite"] as const;

const MODES = ["cold", "warm", "dev"] as const;

type Tool = (typeof TOOLS)[number];

type Mode = (typeof MODES)[number];

type Json =
  | boolean
  | number
  | string
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };

/** A stage's or phase's time, as tomekit records it. */
interface Timed {
  ms: number;
  name: string;
}

/** One build's profile: the `detail` of a `tomekit` performance measure, recorded when `TOMEKIT_PROFILE` is set. */
interface BuildProfile {
  documents: number;
  ms: number;
  phases: Timed[];
  stages: Timed[];
}

interface Result {
  /** Documents the output held, to catch a tool that silently dropped some. */
  documents: number;
  /** Dev imports that threw while an edit was being served. */
  failures?: number;
  /** Cold or warm `vite build`, or dev start until the first import returns. */
  ms: number;
  /** tomekit's profile of each build: the one in a cold or warm build, and the last one after each dev edit. */
  profiles?: BuildProfile[];
  /** Each edit's time from writing the file until the dev server serves it. */
  updates?: number[];
}

function isBuildProfile(value: unknown): value is BuildProfile {
  return (
    value instanceof Object &&
    "ms" in value &&
    "phases" in value &&
    "stages" in value
  );
}

function isResult(value: unknown): value is Result {
  return value instanceof Object && "ms" in value && "documents" in value;
}

/** A `JSON.parse` reviver: JSON has no Infinity, so an edit that timed out was written as `null`. */
function reviveTimeout(_key: string, value: Json): Json {
  return value ?? Number.POSITIVE_INFINITY;
}

function isTool(value: string): value is Tool {
  return TOOLS.some((tool) => tool === value);
}

function isMode(value: string): value is Mode {
  return MODES.some((mode) => mode === value);
}

export {
  type BuildProfile,
  isBuildProfile,
  isMode,
  isResult,
  isTool,
  MODES,
  type Mode,
  type Result,
  reviveTimeout,
  type Tool,
  TOOLS,
};
