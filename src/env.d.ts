// Additions to the generated Env (worker-configuration.d.ts) that are not bindings.
interface __BaseEnv_Env {
  /** Injected by OAuthProvider into the env its handlers receive. */
  OAUTH_PROVIDER: import('@cloudflare/workers-oauth-provider').OAuthHelpers
  /** Optional Brevo API base URL (tests point it at a local server). */
  BREVO_API_URL?: string
}
