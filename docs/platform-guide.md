# Platform Guide

Layerless works on any Node.js platform. One line handles all platform differences.

## Auto-detection

```ts
import { platformBudget, platformInfo } from "@layerless/core";

// Use in compile()
.compile({
  store,
  tickBudgetMs: platformBudget(),  // ← that's it
  maxTotalSteps: 20,
})

// Log platform info on startup
console.log(platformInfo());
// "Platform: railway | tickBudget: 300,000ms | No function timeout"
```

## Platform-specific setup

### Vercel (Pages Router)

```ts
// Automatically detected — no config needed
tickBudgetMs: platformBudget()  // → 25,000ms on Hobby, 55,000ms on Pro
```

```ts
// pages/api/chat.ts
export const config = {
  api: { bodyParser: { sizeLimit: "1mb" } },
};
```

### Railway

```ts
// No function timeout — agents can run as long as needed
tickBudgetMs: platformBudget()  // → 300,000ms (5 minutes)
```

Deploy: connect GitHub repo → Railway auto-deploys on push.

### AWS Lambda

```ts
// Reads AWS_LAMBDA_FUNCTION_TIMEOUT env var automatically
tickBudgetMs: platformBudget()  // → (timeout - 5) * 1000
```

Increase Lambda timeout in your function config if agents need longer.

### Render

```ts
tickBudgetMs: platformBudget()  // → 300,000ms
```

### Fly.io

```ts
tickBudgetMs: platformBudget()  // → 300,000ms
```

### Local development

```ts
tickBudgetMs: platformBudget()  // → 300,000ms
```

## Migration between platforms

Moving from Vercel to Railway? Change nothing in your code. `platformBudget()` auto-detects.

Moving from Vercel to AWS Lambda? Change nothing. Auto-detected.

The only thing that changes per platform is the environment variables for your services (Supabase URL, API keys, etc.).
