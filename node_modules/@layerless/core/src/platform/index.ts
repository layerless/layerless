// ─────────────────────────────────────────────────────────────────────────────
// @layerless/core — Platform detection
//
// Auto-detects the hosting platform and returns the correct tickBudgetMs.
// One line replaces all platform-specific configuration.
//
// @example
//   .compile({
//     store,
//     tickBudgetMs: platformBudget(),  // ← works on any platform
//     maxTotalSteps: 20,
//   })
// ─────────────────────────────────────────────────────────────────────────────

export type Platform =
  | "vercel-serverless"
  | "vercel-pro"
  | "aws-lambda"
  | "railway"
  | "render"
  | "fly"
  | "cloudflare-workers"
  | "local"
  | "unknown";

/**
 * Detect the current hosting platform from environment variables.
 */
export function detectPlatform(): Platform {
  const env = process.env;

  // Vercel
  if (env["VERCEL"]) {
    // Vercel Pro / Enterprise have longer limits
    const region = env["VERCEL_REGION"] ?? env["AWS_REGION"];
    if (env["VERCEL_ENV"] === "production" && region) return "vercel-pro";
    return "vercel-serverless";
  }

  // AWS Lambda
  if (env["AWS_LAMBDA_FUNCTION_NAME"]) return "aws-lambda";

  // Railway
  if (env["RAILWAY_ENVIRONMENT"] || env["RAILWAY_PROJECT_ID"]) return "railway";

  // Render
  if (env["RENDER"]) return "render";

  // Fly.io
  if (env["FLY_APP_NAME"] || env["FLY_REGION"]) return "fly";

  // Cloudflare Workers (no Node.js process.env — unlikely to reach here)
  if (typeof globalThis !== "undefined" && "caches" in globalThis &&
      !("process" in globalThis)) return "cloudflare-workers";

  // Local development
  if (env["NODE_ENV"] === "development" || !env["NODE_ENV"]) return "local";

  return "unknown";
}

/**
 * Returns the recommended tickBudgetMs for the current platform.
 * Use this instead of hardcoding a value — it works everywhere.
 *
 * @example
 * .compile({
 *   store,
 *   tickBudgetMs: platformBudget(),
 *   maxTotalSteps: 20,
 * })
 *
 * Platform budgets:
 *   Vercel Serverless  → 25,000ms  (5s before 30s limit)
 *   Vercel Pro         → 55,000ms  (5s before 60s limit)
 *   AWS Lambda default → 25,000ms  (reads TIMEOUT env var if set)
 *   Railway            → 300,000ms (5 minutes — no platform limit)
 *   Render             → 300,000ms (5 minutes — no platform limit)
 *   Fly.io             → 300,000ms (5 minutes — no platform limit)
 *   Local dev          → 300,000ms (5 minutes)
 *   Unknown            → 25,000ms  (safe default)
 */
export function platformBudget(): number {
  const platform = detectPlatform();

  switch (platform) {
    case "vercel-serverless":
      return 25_000;

    case "vercel-pro":
      return 55_000;

    case "aws-lambda": {
      // AWS Lambda exposes the configured timeout via context, not env.
      // But some wrappers set AWS_LAMBDA_FUNCTION_TIMEOUT.
      const timeout = parseInt(process.env["AWS_LAMBDA_FUNCTION_TIMEOUT"] ?? "30");
      return Math.max((timeout - 5) * 1000, 5_000);
    }

    case "railway":
    case "render":
    case "fly":
    case "local":
      return 300_000;  // 5 minutes — no serverless timeout

    case "cloudflare-workers":
      return 25_000;   // Workers have a 30s CPU limit

    default:
      return 25_000;   // safe conservative default
  }
}

/**
 * Get a human-readable description of the current platform and budget.
 * Useful for startup logs.
 *
 * @example
 * console.log(platformInfo());
 * // "Platform: railway | tickBudget: 300,000ms | No function timeout"
 */
export function platformInfo(): string {
  const platform = detectPlatform();
  const budget   = platformBudget();
  const notes: Record<Platform, string> = {
    "vercel-serverless":  "30s function limit",
    "vercel-pro":         "60s function limit",
    "aws-lambda":         "Lambda timeout",
    "railway":            "No function timeout",
    "render":             "No function timeout",
    "fly":                "No function timeout",
    "cloudflare-workers": "30s CPU limit",
    "local":              "Local development",
    "unknown":            "Unknown platform — using safe default",
  };
  return `Platform: ${platform} | tickBudget: ${budget.toLocaleString()}ms | ${notes[platform]}`;
}
