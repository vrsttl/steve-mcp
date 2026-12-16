/**
 * Stand-in for a Workers Rate Limiting binding. The real binding is not
 * available in Node, and under wrangler dev its counters are local and best
 * effort, so unit tests use this: a fixed limit per key, a failed call does
 * not count (as on Cloudflare), and reset() plays the period running out.
 */

export class FakeRateLimiter {
  /** Every key passed to limit(), in order, for assertions. */
  readonly keys: string[] = []
  private readonly counts = new Map<string, number>()

  constructor(readonly max: number) {}

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(key)
    const count = this.counts.get(key) ?? 0
    if (count >= this.max) return { success: false }
    this.counts.set(key, count + 1)
    return { success: true }
  }

  /** The period ran out: every key starts again from zero. */
  reset(): void {
    this.counts.clear()
  }
}
