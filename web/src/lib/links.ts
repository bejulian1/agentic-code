/** Link safety and host recognition for links in assistant messages. */

export type GitHostKey = "github" | "gitlab" | "bitbucket" | "codeberg" | "gitea" | "forgejo" | "azure-devops" | "gerrit";
export type SiteKind = "docs" | "npm" | "local" | "video" | "mail";

export interface GitReference {
  type: "pr" | "mr" | "issue" | "commit" | "discussion" | "change";
  id: string;
  repo?: string;
}

export type LinkInfo =
  | { kind: "git"; host: GitHostKey; hostName: string; ref?: GitReference }
  | { kind: "site"; site: SiteKind; hostName: string }
  | { kind: "external"; hostName: string };

const SAFE_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

/** Only absolute http(s) and mailto URLs become links. Everything else stays text. */
export function safeUrl(raw: string): URL | null {
  const value = raw.trim().replace(/^<(.*)>$/, "$1");
  // Control characters and whitespace never appear in a URL an agent means to link.
  if (!value || /[\u0000- \u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return SAFE_PROTOCOLS.has(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

const gitHostNames: Record<GitHostKey, string> = {
  github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", codeberg: "Codeberg", gitea: "Gitea",
  forgejo: "Forgejo", "azure-devops": "Azure DevOps", gerrit: "Gerrit",
};

function gitHostFor(host: string): GitHostKey | null {
  if (host === "github.com" || host.endsWith(".github.com") || host === "gist.github.com") return "github";
  if (host === "gitlab.com" || /(^|\.)gitlab\./.test(host)) return "gitlab";
  if (host === "bitbucket.org" || /(^|\.)bitbucket\./.test(host)) return "bitbucket";
  if (host === "codeberg.org") return "codeberg";
  if (/(^|\.)forgejo\./.test(host) || host === "forgejo.org") return "forgejo";
  if (host === "gitea.com" || /(^|\.)gitea\./.test(host)) return "gitea";
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return "azure-devops";
  if (/(^|\.)gerrit[.-]|-review\.googlesource\.com$|^review\./.test(host)) return "gerrit";
  return null;
}

function referenceFor(host: GitHostKey, path: string, hash: string): GitReference | undefined {
  const segments = path.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  let match: RegExpMatchArray | null;
  if (host === "github") {
    if ((match = path.match(/^\/([^/]+)\/([^/]+)\/(pull|issues|discussions)\/(\d+)/)))
      return { type: match[3] === "pull" ? "pr" : match[3] === "issues" ? "issue" : "discussion", id: match[4], repo: `${match[1]}/${match[2]}` };
    if ((match = path.match(/^\/([^/]+)\/([^/]+)\/commit\/([0-9a-f]{7,40})/i)))
      return { type: "commit", id: match[3].slice(0, 7), repo: `${match[1]}/${match[2]}` };
    return undefined;
  }
  if (host === "gitlab") {
    if ((match = path.match(/^\/(.+?)\/-\/(merge_requests|issues|work_items)\/(\d+)/)))
      return { type: match[2] === "merge_requests" ? "mr" : "issue", id: match[3], repo: match[1] };
    if ((match = path.match(/^\/(.+?)\/-\/commit\/([0-9a-f]{7,40})/i))) return { type: "commit", id: match[2].slice(0, 7), repo: match[1] };
    return undefined;
  }
  if (host === "bitbucket") {
    if ((match = path.match(/^\/([^/]+)\/([^/]+)\/(pull-requests|issues)\/(\d+)/)))
      return { type: match[3] === "issues" ? "issue" : "pr", id: match[4], repo: `${match[1]}/${match[2]}` };
    if ((match = path.match(/^\/([^/]+)\/([^/]+)\/commits\/([0-9a-f]{7,40})/i))) return { type: "commit", id: match[3].slice(0, 7), repo: `${match[1]}/${match[2]}` };
    return undefined;
  }
  if (host === "azure-devops") {
    const at = segments.findIndex((part) => part.toLowerCase() === "pullrequest");
    if (at > 0 && /^\d+$/.test(segments[at + 1] ?? "")) return { type: "pr", id: segments[at + 1], repo: segments[at - 1] };
    return undefined;
  }
  if (host === "gerrit") {
    if ((match = path.match(/\/c\/(?:(.+?)\/\+\/)?(\d+)/) ?? hash.match(/^#\/c\/(?:(.+?)\/\+\/)?(\d+)/)))
      return { type: "change", id: match[2], repo: match[1] };
    return undefined;
  }
  // Codeberg, Gitea and Forgejo share the Gitea URL layout.
  if ((match = path.match(/^\/([^/]+)\/([^/]+)\/(pulls|issues)\/(\d+)/)))
    return { type: match[3] === "pulls" ? "pr" : "issue", id: match[4], repo: `${match[1]}/${match[2]}` };
  if ((match = path.match(/^\/([^/]+)\/([^/]+)\/commit\/([0-9a-f]{7,40})/i))) return { type: "commit", id: match[3].slice(0, 7), repo: `${match[1]}/${match[2]}` };
  return undefined;
}

export function classifyLink(url: URL): LinkInfo {
  if (url.protocol === "mailto:") return { kind: "site", site: "mail", hostName: url.pathname };
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const gitHost = gitHostFor(host);
  if (gitHost) return { kind: "git", host: gitHost, hostName: gitHostNames[gitHost], ref: referenceFor(gitHost, url.pathname, url.hash) };
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "0.0.0.0" || host.endsWith(".localhost"))
    return { kind: "site", site: "local", hostName: url.host };
  if (host === "npmjs.com" || host === "npmjs.org" || host.endsWith(".npmjs.com")) return { kind: "site", site: "npm", hostName: "npm" };
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") return { kind: "site", site: "video", hostName: "YouTube" };
  if (host === "developer.mozilla.org") return { kind: "site", site: "docs", hostName: "MDN" };
  if (/^(?:docs|doc|developer|developers|devdocs)\./.test(host) || host.startsWith("readthedocs") || host.endsWith(".readthedocs.io")
    || /^\/docs?(?:\/|$)/.test(url.pathname)) return { kind: "site", site: "docs", hostName: host };
  return { kind: "external", hostName: host };
}

/** The short label for a bare Git reference: «PR #128», «!42», «Issue #7», «a1b2c3d». */
export function referenceLabel(host: GitHostKey, ref: GitReference) {
  switch (ref.type) {
    case "mr": return `!${ref.id}`;
    case "pr": return host === "gitlab" ? `!${ref.id}` : `PR #${ref.id}`;
    case "issue": return host === "gitlab" ? `#${ref.id}` : `Issue #${ref.id}`;
    case "discussion": return `Diskusjon #${ref.id}`;
    case "change": return `Endring ${ref.id}`;
    case "commit": return ref.id;
  }
}

/** «github.com/owner/repo/blob/…» without protocol, trailing slash or overlong tails. */
export function shortUrl(url: URL, max = 52) {
  if (url.protocol === "mailto:") return url.pathname;
  const text = `${url.host.replace(/^www\./, "")}${url.pathname === "/" ? "" : decodeURI(url.pathname)}${url.search}${url.hash}`.replace(/\/$/, "");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const fileExtensions = new Set(`
  ts tsx mts cts js jsx mjs cjs json jsonc md mdx css scss less html htm vue svelte astro py rs go java kt kts swift rb php
  c h cc cpp hpp cs sh bash zsh fish yml yaml toml ini env lock sql graphql gql proto txt xml svg csv tsv dockerfile
  gradle properties cfg conf mk`.split(/\s+/).filter(Boolean));

/** Inline code that names a repo file, e.g. `src/foo.ts:42`, `./web/index.html` or `package.json`. */
export function looksLikeFilePath(value: string) {
  const match = /^(?:\.{1,2}\/|~\/|\/)?((?:[\w@+.-]+\/)*)([\w@+.-]*\.([A-Za-z0-9]{1,10}))(?::\d+(?::\d+)?(?:-\d+)?)?$/.exec(value.trim());
  if (!match || /^\.+$/.test(match[2])) return false;
  return fileExtensions.has(match[3].toLowerCase()) || (Boolean(match[1]) && /[A-Za-z]/.test(match[3]));
}
