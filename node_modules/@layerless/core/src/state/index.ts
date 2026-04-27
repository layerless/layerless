// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — defineState + StateManager
// ─────────────────────────────────────────────────────────────────────────────

import {
  type AgentCheckpoint,
  type AnyValueField,
  type Reducer,
  type RunId,
  type RunStatus,
  type StateSchemaDef,
  type UserState,
  StateSchema,
  bumpVersion,
  makeRunId,
} from "../types/index.js";

// ── Built-in reducers ─────────────────────────────────────────────────────────

/** Appends incoming items — never overwrites history. Safe across cold starts. */
export const messagesReducer: Reducer<unknown[]> = (prev, next) => [...prev, ...next];

/** Deduplicates by JSON identity — safe for primitives and plain objects. */
export const dedupeReducer: Reducer<unknown[]> = (prev, next) => {
  const seen = new Set(prev.map((v) => JSON.stringify(v)));
  return [...prev, ...next.filter((v) => !seen.has(JSON.stringify(v)))];
};

/** Last-write-wins — the default when no reducer is provided. */
export const replaceReducer: Reducer<unknown> = (_prev, next) => next;

/** Shallow object merge (like Object.assign). */
export const mergeReducer: Reducer<Record<string, unknown>> = (prev, next) => ({
  ...prev,
  ...next,
});

// ── defineState ───────────────────────────────────────────────────────────────

export function defineState<D extends StateSchemaDef>(def: D): StateSchema<D> {
  for (const [key, field] of Object.entries(def)) {
    if (field.type !== "value" && field.type !== "internal") {
      throw new Error(
        `defineState: field "${key}" has unknown type "${(field as { type: string }).type}". ` +
        `Use "value" or "internal".`,
      );
    }
  }
  return new StateSchema(def);
}

// ── StateManager ──────────────────────────────────────────────────────────────

export class StateManager<D extends StateSchemaDef> {
  private _checkpoint: AgentCheckpoint<UserState<D>>;
  private _dirty = false;

  constructor(
    private readonly schema: StateSchema<D>,
    checkpoint: AgentCheckpoint<UserState<D>>,
  ) {
    this._checkpoint = checkpoint;
  }

  // ── Read ─────────────────────────────────────────────────────────────────

  get runId():     RunId     { return this._checkpoint.runId; }
  get status():    RunStatus { return this._checkpoint.meta.status; }
  get tickCount(): number    { return this._checkpoint.meta.tickCount; }
  get stepCount(): number    { return this._checkpoint.meta.stepCount; }
  get current():   Readonly<UserState<D>> { return this._checkpoint.state; }

  get<K extends keyof UserState<D>>(key: K): UserState<D>[K] {
    return this._checkpoint.state[key];
  }

  // ── Write ────────────────────────────────────────────────────────────────

  set(partial: Partial<UserState<D>>): void {
    const nextState = { ...this._checkpoint.state };

    for (const [key, nextValue] of Object.entries(partial) as [string, unknown][]) {
      const fieldDef = this.schema.__def[key];
      if (!fieldDef || fieldDef.type === "internal") {
        throw new Error(`StateManager.set: "${key}" is not a user-defined field.`);
      }
      const prev = nextState[key as keyof UserState<D>];
      const reducer: Reducer<unknown> =
        (fieldDef as AnyValueField).reducer ?? replaceReducer;

      (nextState as Record<string, unknown>)[key] = reducer(prev, nextValue);
    }

    this._checkpoint = bumpVersion({ ...this._checkpoint, state: nextState });
    this._dirty = true;
  }

  // ── Framework internals ──────────────────────────────────────────────────

  /** Returns the checkpoint if dirty, then clears the dirty flag. */
  __takeCheckpoint(): AgentCheckpoint<UserState<D>> | null {
    if (!this._dirty) return null;
    this._dirty = false;
    return this._checkpoint;
  }

  __snapshot(): AgentCheckpoint<UserState<D>> {
    return this._checkpoint;
  }

  __updateMeta(patch: Partial<AgentCheckpoint["meta"]>): void {
    this._checkpoint = {
      ...this._checkpoint,
      meta: {
        ...this._checkpoint.meta,
        ...patch,
        version:   this._checkpoint.meta.version + 1,
        updatedAt: Date.now(),
      },
    };
    this._dirty = true;
  }
}

// ── createInitialCheckpoint ───────────────────────────────────────────────────

export function createInitialCheckpoint<D extends StateSchemaDef>(
  schema: StateSchema<D>,
  options: {
    runId?:        RunId;
    metadata?:     Record<string, unknown>;
    initialState?: Partial<UserState<D>>;
  } = {},
): AgentCheckpoint<UserState<D>> {
  const state = {} as UserState<D>;

  for (const [key, field] of Object.entries(schema.__def)) {
    if (field.type === "internal") continue;
    (state as Record<string, unknown>)[key] =
      structuredClone((field as AnyValueField).default);
  }

  if (options.initialState) {
    Object.assign(state, options.initialState);
  }

  const now = Date.now();
  return {
    runId: options.runId ?? makeRunId(),
    state,
    meta: {
      version:   0,
      stepCount: 0,
      tickCount: 0,
      status:    "idle",
      createdAt: now,
      updatedAt: now,
    },
    metadata: options.metadata ?? {},
  };
}

export type { InferState } from "../types/index.js";
