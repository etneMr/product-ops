import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Real Lark app. lark-relay and prd-digest must not follow the test-company profile. */
export const larkAppId = "cli_ab983b383af89f01";

export function withLarkProfile(args: string[]): string[] {
  return ["--profile", larkAppId, ...args];
}

export function larkBin(): string | undefined {
  const fromEnv = process.env.LARK_CLI;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  for (const dir of dirs) {
    const candidate = path.join(dir, "lark-cli");
    if (existsSync(candidate)) return candidate;
  }
  const local = path.join(homedir(), ".local", "bin", "lark-cli");
  if (existsSync(local)) return local;
  return undefined;
}

export function redact(text: string): string {
  return text.replace(/\b[ut]-[A-Za-z0-9._-]{8,}\b/g, "[redacted]");
}
