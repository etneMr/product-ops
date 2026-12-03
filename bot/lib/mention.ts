export function foldMention(value: string): string {
  let token = value.trim().toLowerCase().replace(/^@/, "");
  if (token.startsWith("prd:")) token = token.slice(4);
  return token.replace(/[-_\s]/g, "");
}

const GENERIC_PARTS = new Set([
  "frontend",
  "backend",
  "management",
  "library",
  "application",
  "project",
  "projects",
  "service",
  "services",
]);

export function nameNeedles(name: string): string[] {
  const folded = foldMention(name);
  const parts = name
    .toLowerCase()
    .split(/[-_]+/)
    .map((part) => part.replace(/[^a-z0-9]/g, ""))
    .filter((part) => part.length >= 8 && !GENERIC_PARTS.has(part));
  const single = !name.includes("-") && !name.includes("_");
  const needles = (folded.length >= 8 || (single && folded.length >= 6)) && !GENERIC_PARTS.has(folded) ? [folded, ...parts] : parts;
  return [...new Set(needles)];
}
