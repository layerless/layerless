// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — RAG (Retrieval-Augmented Generation)
//
// A first-class "rag" node type that works with ANY vector store.
// We don't compete with Pinecone or LlamaIndex — we make them work
// correctly inside a stateful agent with persistence and contracts.
//
// What this adds over calling Pinecone directly:
//   - Retrieved context is saved in state (survives cold starts)
//   - Cost tracked: embedding call + LLM call = full picture
//   - Contracts enforced: "must retrieve >= 1 result" etc.
//   - Dev server shows retrieval results per run
//   - Budget enforced: won't retrieve if cost ceiling hit
//
// Supported vector stores (via adapter):
//   PineconeAdapter    → Pinecone
//   SupabaseAdapter    → Supabase pgvector (free tier works)
//   OpenAIAdapter      → OpenAI embeddings + any store
//   CustomAdapter      → implement VectorStore interface
//
// @example
//   const retrieve = defineNode("retrieve_context", {
//     type:        "rag",
//     vectorStore: new PineconeAdapter({ index: pinecone.index("docs") }),
//     topK:        5,
//     queryFrom:   (state) => state.messages.at(-1)?.content ?? "",
//     storeAs:     "context",   // state field to store results in
//   })
// ─────────────────────────────────────────────────────────────────────────────

import type { StateSchemaDef, UserState } from "../types/index.js";
import type { NodeContext } from "../node/index.js";
import type { NodeContracts } from "../contracts/index.js";

// ── Vector store interface ────────────────────────────────────────────────────

export interface VectorSearchResult {
  /** The text content of the retrieved chunk. */
  content:  string;
  /** Similarity score (0-1, higher = more relevant). */
  score:    number;
  /** Source metadata — document ID, URL, page number, etc. */
  metadata: Record<string, unknown>;
}

export interface VectorStore {
  /**
   * Search for similar documents.
   * @param query   The search query (text — will be embedded automatically)
   * @param topK    Number of results to return
   * @param filter  Optional metadata filter
   */
  search(
    query:   string,
    topK:    number,
    filter?: Record<string, unknown>,
  ): Promise<VectorSearchResult[]>;

  /**
   * Optional: embed text (if the store handles embeddings internally).
   * Leave undefined if the store accepts text queries directly.
   */
  embed?: (text: string) => Promise<number[]>;
}

// ── RAG node definition ───────────────────────────────────────────────────────

export interface RagNodeDef<D extends StateSchemaDef> {
  type: "rag";

  /** The vector store to query. */
  vectorStore: VectorStore;

  /**
   * How many results to retrieve.
   * @default 5
   */
  topK?: number;

  /**
   * Extract the query string from current state.
   * Defaults to the last user message.
   */
  queryFrom?: (state: Readonly<UserState<D>>) => string;

  /**
   * Which state field to store the retrieved results in.
   * @default "context"
   */
  storeAs?: keyof UserState<D> & string;

  /**
   * Optional metadata filter passed to the vector store.
   * Use to filter by tenant, document type, date range, etc.
   */
  filter?: (state: Readonly<UserState<D>>, ctx: NodeContext) => Record<string, unknown>;

  /**
   * Format retrieved results into a string to inject into the LLM context.
   * @default joins content with "\n\n---\n\n"
   */
  format?: (results: VectorSearchResult[]) => string;

  /**
   * Minimum similarity score to include a result (0-1).
   * @default 0.5
   */
  minScore?: number;

  /** Runtime contracts — enforced before and after retrieval. */
  contracts?: NodeContracts<D>;
}

// ── Built-in adapters ─────────────────────────────────────────────────────────

/**
 * Supabase pgvector adapter.
 * Uses your existing Supabase database — no extra service needed.
 * Requires the pgvector extension and an embeddings column.
 *
 * @example
 * // In Supabase SQL editor:
 * // create extension if not exists vector;
 * // create table documents (
 * //   id      bigserial primary key,
 * //   content text,
 * //   embedding vector(1536),
 * //   metadata jsonb
 * // );
 *
 * const store = new SupabaseVectorAdapter({
 *   supabase,
 *   table:         "documents",
 *   embeddingCol:  "embedding",
 *   contentCol:    "content",
 *   embeddingFn:   (text) => openai.embeddings.create({ input: text, model: "text-embedding-3-small" })
 *                             .then((r) => r.data[0].embedding),
 * })
 */
export class SupabaseVectorAdapter implements VectorStore {
  constructor(private readonly opts: {
    supabase:    { rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown[]; error: unknown }> };
    table:       string;
    embeddingCol?: string;
    contentCol?:   string;
    embeddingFn:   (text: string) => Promise<number[]>;
    rpcFn?:        string;  // default: "match_documents"
  }) {}

  async search(query: string, topK: number, filter?: Record<string, unknown>): Promise<VectorSearchResult[]> {
    const embedding = await this.opts.embeddingFn(query);
    const rpcFn     = this.opts.rpcFn ?? "match_documents";

    const { data, error } = await this.opts.supabase.rpc(rpcFn, {
      query_embedding: embedding,
      match_count:     topK,
      ...(filter && { filter }),
    });

    if (error) throw new Error(`SupabaseVectorAdapter.search: ${JSON.stringify(error)}`);

    return ((data ?? []) as Record<string, unknown>[]).map((row) => ({
      content:  String(row[this.opts.contentCol ?? "content"] ?? ""),
      score:    Number(row["similarity"] ?? row["score"] ?? 0),
      metadata: (row["metadata"] as Record<string, unknown>) ?? {},
    }));
  }
}

/**
 * Generic adapter for any Pinecone-compatible store.
 * Works with Pinecone, Weaviate, Qdrant, or any store with a query() method.
 *
 * @example
 * const store = new PineconeAdapter({
 *   index:       pinecone.index("my-index"),
 *   embeddingFn: (text) => openai.embeddings.create(...),
 * })
 */
export class PineconeAdapter implements VectorStore {
  constructor(private readonly opts: {
    index: {
      query(args: {
        vector:          number[];
        topK:            number;
        filter?:         Record<string, unknown>;
        includeMetadata?: boolean;
      }): Promise<{
        matches: Array<{
          id:       string;
          score:    number;
          metadata?: Record<string, unknown>;
        }>;
      }>;
    };
    embeddingFn: (text: string) => Promise<number[]>;
    contentField?: string;  // metadata field containing text, default: "content"
  }) {}

  async search(query: string, topK: number, filter?: Record<string, unknown>): Promise<VectorSearchResult[]> {
    const vector  = await this.opts.embeddingFn(query);
    const results = await this.opts.index.query({
      vector,
      topK,
      includeMetadata: true,
      ...(filter && { filter }),
    });

    const contentField = this.opts.contentField ?? "content";
    return (results.matches ?? []).map((m) => ({
      content:  String(m.metadata?.[contentField] ?? m.id),
      score:    m.score,
      metadata: m.metadata ?? {},
    }));
  }
}

// ── executeRagNode ────────────────────────────────────────────────────────────

/**
 * Execute a RAG node — retrieve context and store it in state.
 * Called by the runner executor when node.def.type === "rag".
 */
export async function executeRagNode<D extends StateSchemaDef>(
  def:   RagNodeDef<D>,
  state: Readonly<UserState<D>>,
  ctx:   NodeContext,
): Promise<{
  patch:    Partial<UserState<D>>;
  results:  VectorSearchResult[];
  queryUsed: string;
}> {
  // Extract query
  const queryFn   = def.queryFrom ?? ((s) => {
    const msgs = (s as Record<string, unknown>)["messages"];
    if (Array.isArray(msgs)) {
      return String((msgs as Array<{ role: string; content: string }>).at(-1)?.content ?? "");
    }
    return "";
  });
  const query = queryFn(state);

  if (!query.trim()) {
    console.warn(`[layerless:rag] node "${ctx.runId}" — empty query, skipping retrieval`);
    return { patch: {}, results: [], queryUsed: query };
  }

  // Retrieve
  const topK    = def.topK ?? 5;
  const filter  = def.filter?.(state, ctx);
  const results = await def.vectorStore.search(query, topK, filter);

  // Filter by minimum score
  const minScore   = def.minScore ?? 0.5;
  const filtered   = results.filter((r) => r.score >= minScore);

  // Format into string
  const formatFn = def.format ?? ((rs: VectorSearchResult[]) =>
    rs.map((r: VectorSearchResult, i: number) => `[${i + 1}] ${r.content}`).join("\n\n---\n\n")
  );
  const contextText = formatFn(filtered);

  // Store in state
  const storeAs = (def.storeAs ?? "context") as keyof UserState<D>;
  const patch   = { [storeAs]: contextText } as unknown as Partial<UserState<D>>;

  return { patch, results: filtered, queryUsed: query };
}

// ── Default formatter ─────────────────────────────────────────────────────────

export function defaultRagFormatter(results: VectorSearchResult[]): string {
  if (results.length === 0) return "No relevant context found.";
  return results
    .map((r, i) => `[Source ${i + 1}] (relevance: ${(r.score * 100).toFixed(0)}%)\n${r.content}`)
    .join("\n\n---\n\n");
}
