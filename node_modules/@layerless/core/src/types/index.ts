// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — types
//
// Type design rules:
//   1. Use `any` for internal schema representation (avoids Reducer contravariance)
//   2. Expose strongly-typed helpers at every public boundary
//   3. Never export `any` in a public-facing position
// ─────────────────────────────────────────────────────────────────────────────

// ── Primitives ────────────────────────────────────────────────────────────────

export type RunId = string & { readonly __brand: "RunId" };

export function makeRunId(id?: string): RunId {
  return (id ?? `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`) as RunId;
}

export type RunStatus =
  | "idle"
  | "running"
  | "yielded"
  | "interrupted"
  | "done"
  | "error";

// ── Reducer ───────────────────────────────────────────────────────────────────

export type Reducer<T> = (prev: T, next: T) => T;

// ── Field definitions ─────────────────────────────────────────────────────────
//
// We use `any` in the internal schema representation (AnyValueField / StateSchemaDef)
// to avoid TypeScript's function-parameter contravariance rejecting concrete
// Reducer<string[]> when the constraint expects Reducer<unknown>.
//
// Public consumers write ValueField<T> which keeps full type safety.
// The `any` is quarantined inside the schema representation and never leaks
// into the inferred state type (UserState extracts `default` directly).

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyValueField  = { type: "value"; default: any; reducer?: (prev: any, next: any) => any };
export type InternalField  = { type: "internal" };
export type AnyField       = AnyValueField | InternalField;
export type StateSchemaDef = Record<string, AnyField>;

/** Strongly-typed field — what consumers actually write. */
export type ValueField<T> = {
  type: "value";
  default: T;
  reducer?: Reducer<T>;
};

// ── State inference ───────────────────────────────────────────────────────────

/** Extract the user-facing state shape from a StateSchemaDef. */
export type UserState<D extends StateSchemaDef> = {
  [K in keyof D as D[K] extends InternalField ? never : K]:
    D[K] extends AnyValueField ? D[K]["default"] : never;
};

/** Infer the TypeScript type from a StateSchema token. */
export type InferState<S> =
  S extends StateSchema<infer D> ? UserState<D> : never;

// ── AgentCheckpoint ───────────────────────────────────────────────────────────

export interface AgentCheckpoint<
  S extends Record<string, unknown> = Record<string, unknown>,
> {
  runId: RunId;
  state: S;
  meta: {
    version:      number;
    stepCount:    number;
    tickCount:    number;
    status:       RunStatus;
    createdAt:    number;
    updatedAt:    number;
    errorMessage?: string;
  };
  metadata: Record<string, unknown>;
}

export function bumpVersion<S extends Record<string, unknown>>(
  checkpoint: AgentCheckpoint<S>,
  patch: Partial<AgentCheckpoint<S>["meta"]> = {},
): AgentCheckpoint<S> {
  return {
    ...checkpoint,
    meta: {
      ...checkpoint.meta,
      ...patch,
      version:   checkpoint.meta.version + 1,
      updatedAt: Date.now(),
    },
  };
}

// ── AgentStore ────────────────────────────────────────────────────────────────

export interface AgentStore {
  get(runId: RunId): Promise<AgentCheckpoint | null>;
  set(runId: RunId, checkpoint: AgentCheckpoint, expectedVersion: number): Promise<void>;
  delete(runId: RunId): Promise<void>;
  list(options?: {
    tenantId?: string;
    status?:   RunStatus;
    limit?:    number;
    cursor?:   string;
  }): Promise<{ checkpoints: AgentCheckpoint[]; nextCursor?: string }>;
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class OptimisticLockError extends Error {
  constructor(
    public readonly runId:            RunId,
    public readonly expectedVersion:  number,
    public readonly actualVersion:    number,
  ) {
    super(
      `Optimistic lock conflict on run "${runId}": ` +
      `expected version ${expectedVersion}, got ${actualVersion}`,
    );
    this.name = "OptimisticLockError";
  }
}

export class RunNotFoundError extends Error {
  constructor(public readonly runId: RunId) {
    super(`Run "${runId}" not found`);
    this.name = "RunNotFoundError";
  }
}

export class MissingConfigError extends Error {
  constructor(field: string) {
    super(
      `Layerless: cannot compile graph without required field "${field}". ` +
      `Production agents must declare this before going live.`,
    );
    this.name = "MissingConfigError";
  }
}

// ── StateSchema token ─────────────────────────────────────────────────────────

export class StateSchema<D extends StateSchemaDef> {
  /** @internal — never access outside of @layerless/core */
  readonly __def: D;
  constructor(def: D) { this.__def = def; }
}
