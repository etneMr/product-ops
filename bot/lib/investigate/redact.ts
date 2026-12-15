/**
 * Evidence is stored and later quoted to the owner, so credentials that a
 * ticket or thread happens to contain must not be copied into it. This is a
 * line-level safety net, not proof that nothing sensitive is left.
 */
const SECRET_LINE =
  /(?:pass(?:word|wd)?|pwd|mật\s*khẩu|secret|api[_ -]?key|access[_ -]?token|auth(?:orization)?|bearer|private[_ -]?key|credential|otp)\b\s*[:=*]/i;
const URL_RE = /https?:\/\/[^\s)>\]"']+/g;
const MD_LINK = /\[([^\]]*)\]\((https?:\/\/[^)]*)\)/g;
const HTML_TABLE = /<table[\s\S]*?<\/table>/gi;
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
const MD_IMAGE = /!\[[^\]]*\]\([^)]*\)/g;

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "link";
  }
}

/** Drop tables (often account/password grids), images, and replace links by their host: link paths can carry access tokens. */
export function stripRich(text: string): string {
  return text
    .replace(HTML_COMMENT, "")
    .replace(HTML_TABLE, "[table removed]")
    .replace(MD_IMAGE, "[image]")
    .replace(MD_LINK, (_m, label: string, url: string) => `${label.startsWith("http") ? "" : label} [link: ${host(url)}]`.trim())
    .replace(URL_RE, (url) => `[link: ${host(url)}]`);
}

export function redactSecrets(text: string): string {
  return text
    .split("\n")
    .map((line) => (SECRET_LINE.test(line) ? "[redacted: line looks like a credential]" : line))
    .join("\n");
}
