const BRANCH_PART = /^[a-z0-9][a-z0-9._-]*$/i;

/** Mirrors the server's branch rule, so a prefix that passes here also passes there. */
export function isValidBranchName(name: string) {
  return name.length > 0 && name.length <= 120 && !name.includes("..") &&
    name.split("/").every((part) => BRANCH_PART.test(part) && !part.endsWith(".") && !part.endsWith(".lock"));
}

export function validateWorktreePrefix(prefix: string): string | null {
  if (!prefix) return null;
  if (prefix.length > 40) return "Prefikset kan være på høyst 40 tegn.";
  if (!isValidBranchName(`${prefix}eksempel`)) {
    return "Bruk små bokstaver, tall, punktum, bindestrek og skråstrek, for eksempel ac/ eller team-ac-.";
  }
  return null;
}

export function slugifyBranch(text: string, maxLength = 40): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/æ/gi, "ae").replace(/ø/gi, "o").replace(/å/gi, "a")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, maxLength).replace(/-+$/, "");
}

/** A readable, unique branch for a new worktree thread, such as ac/fiks-innlogging-3f9a. */
export function worktreeBranchName(prefix: string, text: string, suffix: string, template = ""): string {
  const slug = slugifyBranch(text.split(/\s+/).slice(0, 6).join(" ")) || "trad";
  const candidate = template ? template.replace(/\{(prefix|title|id)\}/g, (_, key: string) =>
    key === "prefix" ? prefix : key === "title" ? slug : suffix) : `${prefix}${slug}-${suffix}`;
  return isValidBranchName(candidate) ? candidate : `${"ac/"}${slug}-${suffix}`;
}
