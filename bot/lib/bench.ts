/** First line of a one-agent self-test. The gateway tasks only that agent. */
export const BENCH_MARK = "[product-ops bench]";

export function benchMessage(agent: string, body: string): string {
  return `${BENCH_MARK}\nagent: ${agent}\n---\n${body}`;
}
