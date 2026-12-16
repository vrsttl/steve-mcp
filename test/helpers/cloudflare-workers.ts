/** Node stand-in for the `cloudflare:workers` module (unit tests only). */
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    readonly ctx: ExecutionContext,
    readonly env: Env,
  ) {}
}

export const env = {}

// The Workers runtime exposes the Worker's compatibility flags here; the OAuth
// provider reads global_fetch_strictly_public before it accepts CIMD clients.
;(globalThis as { Cloudflare?: unknown }).Cloudflare ??= {
  compatibilityFlags: { nodejs_compat: true, global_fetch_strictly_public: true },
}
