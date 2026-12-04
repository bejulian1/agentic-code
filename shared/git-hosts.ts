// Git host parsing adapted from Agentic Desktop, copyright (c) 2026 bejulian1 (MIT).
export type GitHostId = "github" | "gitlab" | "bitbucket" | "codeberg" | "azure-devops" |
  "gitea" | "github-enterprise" | "gitlab-self-managed" | "gerrit";
export type GitHostTier = "primary" | "extra";
export type GitHostCli = "gh" | "glab" | "tea" | "az";

export interface GitHostCapabilities {
  inAppPrCreate: boolean;
  inAppIssues: boolean;
  reviewGuides: boolean;
  prStatusPolling: boolean;
  webCompare: boolean;
  webCommit: boolean;
  webBranch: boolean;
}

export interface GitHostCatalogEntry {
  id: GitHostId;
  name: string;
  tier: GitHostTier;
  domains: readonly string[];
  reviewLabel: string;
  reviewShortLabel: string;
  icon: string;
  cliCommand: GitHostCli | null;
  capabilities: GitHostCapabilities;
}

export interface CustomGitHostConfig {
  id: string;
  hostId: "gitea" | "github-enterprise" | "gitlab-self-managed" | "gerrit";
  name?: string;
  webBaseUrl: string;
  sshHost?: string;
  iconVariant?: "gitea" | "forgejo";
}

export interface DetectedGitHost {
  hostId: GitHostId;
  hostName: string;
  /** Canonical web host, including any port or installation path. */
  instance: string;
  repo: string;
  remoteWebUrl: string;
  reviewLabel: string;
  reviewShortLabel: string;
  icon: string;
  capabilities: GitHostCapabilities;
  cliCommand?: GitHostCli | null;
  cliAvailable?: boolean | null;
  compareUrl?: string | null;
}

export interface LinkedReview {
  hostId: GitHostId;
  instance: string;
  repo: string;
  number: number;
  url: string;
  label: string;
}

/** Both public GitHub and configured GitHub Enterprise instances use pull requests. */
export function isGitHubReview(review: LinkedReview | null | undefined): boolean {
  return review?.hostId === "github" || review?.hostId === "github-enterprise";
}

const webOnly = {
  inAppPrCreate: false, inAppIssues: false, reviewGuides: false, prStatusPolling: false,
  webCompare: true, webCommit: true, webBranch: true,
};
const githubCapabilities = { ...webOnly, inAppPrCreate: true, inAppIssues: true, reviewGuides: true, prStatusPolling: true };
const gerritCapabilities = { ...webOnly, webCompare: false, webCommit: false, webBranch: false };

export const GIT_HOST_CATALOG: readonly GitHostCatalogEntry[] = [
  { id: "github", name: "GitHub", tier: "primary", domains: ["github.com", "www.github.com", "ssh.github.com"], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: "gh", icon: "github", capabilities: githubCapabilities },
  { id: "gitlab", name: "GitLab", tier: "primary", domains: ["gitlab.com", "altssh.gitlab.com"], reviewLabel: "Merge Request", reviewShortLabel: "MR", cliCommand: "glab", icon: "gitlab", capabilities: webOnly },
  { id: "bitbucket", name: "Bitbucket", tier: "primary", domains: ["bitbucket.org", "altssh.bitbucket.org"], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: null, icon: "bitbucket", capabilities: webOnly },
  { id: "codeberg", name: "Codeberg", tier: "primary", domains: ["codeberg.org"], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: "tea", icon: "codeberg", capabilities: webOnly },
  { id: "azure-devops", name: "Azure DevOps", tier: "primary", domains: ["dev.azure.com", "ssh.dev.azure.com", "*.visualstudio.com"], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: "az", icon: "azure-devops", capabilities: webOnly },
  { id: "gitea", name: "Gitea / Forgejo", tier: "primary", domains: [], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: "tea", icon: "gitea", capabilities: webOnly },
  { id: "github-enterprise", name: "GitHub Enterprise", tier: "extra", domains: [], reviewLabel: "Pull Request", reviewShortLabel: "PR", cliCommand: "gh", icon: "github", capabilities: webOnly },
  { id: "gitlab-self-managed", name: "GitLab Self-Managed", tier: "extra", domains: [], reviewLabel: "Merge Request", reviewShortLabel: "MR", cliCommand: "glab", icon: "gitlab", capabilities: webOnly },
  { id: "gerrit", name: "Gerrit", tier: "extra", domains: [], reviewLabel: "Change", reviewShortLabel: "CL", cliCommand: null, icon: "gerrit", capabilities: gerritCapabilities },
];

const githubRepo = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const sshAuthority = /^(?:[a-z0-9_.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/i;
const invalidPart = /[\/\\\x00-\x1f\x7f]/u;
const loneSurrogate = /[\uD800-\uDFFF]/u;

function validPart(part: string): boolean {
  return !!part && part !== "." && part !== ".." && !invalidPart.test(part) && !loneSurrogate.test(part);
}

export function validGitHubRepo(repo: unknown): repo is string {
  return typeof repo === "string" && githubRepo.test(repo) && !repo.endsWith("/.") && !repo.endsWith("/..");
}

function pathParts(path: string): string[] | null {
  const raw = path.replace(/^\//, "").replace(/\/$/, "");
  if (!raw) return [];
  try {
    const parts = raw.split("/").map(decodeURIComponent);
    return parts.every(validPart) ? parts : null;
  } catch {
    return null;
  }
}

const encodePath = (parts: readonly string[]) => parts.map(encodeURIComponent).join("/");

type Address = { url: URL; parts: string[]; ssh: boolean };

function readAddress(input: string, allowSsh: boolean): Address | null {
  const value = input.trim();
  if (/[\\\x00-\x20\x7f]/u.test(value)) return null;
  const scheme = /^(https?|ssh):\/\/[^/?#]+(\/[^?#]*)?(?:[?#].*)?$/i.exec(value);
  if (scheme) {
    const ssh = scheme[1].toLowerCase() === "ssh";
    if (ssh && !allowSsh) return null;
    try {
      const url = new URL(value);
      const parts = pathParts(scheme[2] ?? "");
      if (!url.hostname || !parts) return null;
      return { url, parts, ssh };
    } catch {
      return null;
    }
  }
  if (!allowSsh) return null;
  const scp = /^(?:[^@/:]+@)?(\[[a-f0-9:.]+\]|[a-z0-9_.-]+):(.+)$/i.exec(value);
  if (!scp) return null;
  try {
    const parts = pathParts(scp[2].split(/[?#]/, 1)[0]);
    return parts && { url: new URL(`ssh://${scp[1]}`), parts, ssh: true };
  } catch {
    return null;
  }
}

/** Validates a configured web base and normalizes its host and installation path. */
export function normalizeGitHostWebBase(input: string): string | null {
  const value = input.trim();
  if (/[?#]/.test(value) || /^https?:\/\/[^/]*@/i.test(value)) return null;
  const address = readAddress(value, false);
  if (!address) return null;
  return address.url.origin + (address.parts.length ? `/${encodePath(address.parts)}` : "");
}

export function normalizeGitHostSshHost(input: string): string | null {
  const value = input.trim();
  if (!sshAuthority.test(value)) return null;
  try {
    return new URL(`ssh://${value}`).host.toLowerCase();
  } catch {
    return null;
  }
}

type HostMatch = { entry: GitHostCatalogEntry; webBase: string; instance: string; custom?: CustomGitHostConfig };
type LocatedRepo = HostMatch & { parts: string[] };

function webInstance(webBase: string): string {
  return webBase.replace(/^https?:\/\//, "");
}

function configuredHosts(customHosts: readonly CustomGitHostConfig[]): HostMatch[] {
  return customHosts.flatMap((custom) => {
    const entry = GIT_HOST_CATALOG.find(({ id, domains }) => id === custom.hostId && !domains.length);
    const webBase = normalizeGitHostWebBase(custom.webBaseUrl);
    return entry && webBase ? [{ entry, webBase, instance: webInstance(webBase), custom }] : [];
  });
}

function locateRepo(address: Address, customHosts: readonly CustomGitHostConfig[]): LocatedRepo | null {
  const { url, ssh, parts } = address;
  const hostname = url.hostname.toLowerCase();
  const legacyAzure = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(hostname);
  const azureSsh = hostname === "ssh.dev.azure.com" || hostname === "vs-ssh.visualstudio.com";
  const builtIn = GIT_HOST_CATALOG.find(({ domains }) => domains.includes(hostname) ||
    (domains.includes("*.visualstudio.com") && !!legacyAzure));

  if (builtIn && (ssh || !url.port)) {
    const canonical = builtIn.domains[0];
    const match = { entry: builtIn, webBase: `https://${canonical}`, instance: canonical };
    if (builtIn.id === "azure-devops") {
      if (ssh && azureSsh && parts[0] === "v3") return { ...match, parts: parts.slice(1) };
      if (!ssh && (hostname === canonical || (legacyAzure && !azureSsh))) {
        const azureParts = legacyAzure ? [legacyAzure[1], ...parts.slice(parts[0] === "DefaultCollection" ? 1 : 0)] : parts;
        if (azureParts[2] === "_git") return { ...match, parts: [...azureParts.slice(0, 2), ...azureParts.slice(3)] };
      }
      return null;
    }
    if (ssh || hostname === canonical || hostname === "www.github.com") return { ...match, parts };
    return null;
  }

  const candidates = configuredHosts(customHosts).flatMap((match) => {
    const base = new URL(match.webBase);
    const prefix = pathParts(base.pathname)!;
    const hasPrefix = prefix.every((part, i) => part === parts[i]);
    const alias = match.custom?.sshHost && normalizeGitHostSshHost(match.custom.sshHost);
    const aliasMatch = !!alias && ssh && (alias === url.host.toLowerCase() || alias === hostname);
    const matches = ssh ? aliasMatch || hostname === base.hostname : base.host === url.host && hasPrefix;
    if (!matches) return [];
    const stripPrefix = hasPrefix && (!ssh || parts.length - prefix.length >= minRepoParts(match.entry.id));
    return [{ ...match, parts: stripPrefix ? parts.slice(prefix.length) : parts, aliasMatch, score: stripPrefix ? prefix.length : 0 }];
  }).sort((a, b) => Number(b.aliasMatch) - Number(a.aliasMatch) || b.score - a.score);
  // An SSH URL without an installation prefix may be ambiguous on a shared SSH host.
  const [first, second] = candidates;
  if (first && (!second || first.aliasMatch !== second.aliasMatch || first.score !== second.score)) return first;
  return null;
}

function minRepoParts(hostId: GitHostId): number {
  return hostId === "gerrit" ? 1 : hostId === "azure-devops" ? 3 : 2;
}

function validRepo(hostId: GitHostId, parts: string[]): boolean {
  if (!parts.every(validPart) || parts.length < minRepoParts(hostId)) return false;
  switch (hostId) {
    case "github":
    case "github-enterprise": return validGitHubRepo(parts.join("/"));
    case "azure-devops": return parts.length === 3;
    case "gitlab":
    case "gitlab-self-managed":
    case "gerrit": return true;
    default: return parts.length === 2;
  }
}

function repoWebUrl(match: HostMatch, parts: string[]): string {
  if (match.entry.id === "azure-devops") {
    const [org, project, repo] = parts;
    return `${match.webBase}/${encodePath([org, project, "_git", repo])}`;
  }
  const prefix = match.entry.id === "gerrit" ? "/admin/repos" : "";
  return `${match.webBase}${prefix}/${encodePath(parts)}`;
}

export function detectGitRemote(remoteUrl: string, customHosts: readonly CustomGitHostConfig[] = []): DetectedGitHost | null {
  const address = readAddress(remoteUrl, true);
  if (!address) return null;
  const match = locateRepo(address, customHosts);
  if (!match || !match.parts.length) return null;
  const { entry, instance, custom } = match;
  // Gerrit's authenticated HTTP clone endpoint adds /a/ before the project name.
  const authenticated = entry.id === "gerrit" && !address.ssh && match.parts[0] === "a" && match.parts.length > 1;
  const parts = match.parts.slice(authenticated ? 1 : 0);
  parts[parts.length - 1] = parts.at(-1)!.replace(/\.git$/, "");
  if (!validRepo(entry.id, parts)) return null;
  return {
    hostId: entry.id, hostName: custom?.name || entry.name, instance,
    repo: parts.join("/"), remoteWebUrl: repoWebUrl(match, parts),
    reviewLabel: entry.reviewLabel, reviewShortLabel: entry.reviewShortLabel,
    icon: custom?.iconVariant ?? entry.icon, capabilities: entry.capabilities, cliCommand: entry.cliCommand,
  };
}

export function buildCompareUrl(host: DetectedGitHost, baseBranch: string, headBranch: string): string | null {
  const baseParts = baseBranch.split("/");
  const headParts = headBranch.split("/");
  if (!host.capabilities.webCompare || !baseParts.every(validPart) || !headParts.every(validPart)) return null;
  const base = encodePath(baseParts);
  const head = encodePath(headParts);
  const url = host.remoteWebUrl;
  switch (host.hostId) {
    case "gitlab":
    case "gitlab-self-managed": return `${url}/-/compare/${base}...${head}`;
    case "bitbucket": return `${url}/branches/compare/${head}..${base}`;
    case "azure-devops": return `${url}/branchCompare?baseVersion=GB${base}&targetVersion=GB${head}`;
    default: return `${url}/compare/${base}...${head}`;
  }
}

export function buildCommitUrl(host: DetectedGitHost, sha: string): string | null {
  if (!host.capabilities.webCommit || !validPart(sha)) return null;
  const url = host.remoteWebUrl;
  const commit = encodeURIComponent(sha);
  switch (host.hostId) {
    case "gitlab":
    case "gitlab-self-managed": return `${url}/-/commit/${commit}`;
    case "bitbucket": return `${url}/commits/${commit}`;
    default: return `${url}/commit/${commit}`;
  }
}

export function buildBranchUrl(host: DetectedGitHost, branch: string): string | null {
  const parts = branch.split("/");
  if (!host.capabilities.webBranch || !parts.every(validPart)) return null;
  const ref = encodePath(parts);
  const url = host.remoteWebUrl;
  switch (host.hostId) {
    case "gitlab":
    case "gitlab-self-managed": return `${url}/-/tree/${ref}`;
    case "bitbucket": return `${url}/branch/${ref}`;
    case "azure-devops": return `${url}?version=GB${ref}`;
    case "codeberg":
    case "gitea": return `${url}/src/branch/${ref}`;
    default: return `${url}/tree/${ref}`;
  }
}

const reviewPaths: Record<GitHostId, string> = {
  github: "pull", "github-enterprise": "pull", gitlab: "-/merge_requests", "gitlab-self-managed": "-/merge_requests",
  bitbucket: "pull-requests", codeberg: "pulls", gitea: "pulls", "azure-devops": "pullrequest", gerrit: "+",
};

export function validGitReviewNumber(number: unknown): number is number {
  return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 2_147_483_647;
}

function reviewReference(match: HostMatch, parts: string[], number: number): LinkedReview | null {
  const { entry, instance, webBase } = match;
  if (!validRepo(entry.id, parts) || !validGitReviewNumber(number)) return null;
  const url = entry.id === "gerrit" ? `${webBase}/c/${encodePath(parts)}/+/${number}`
    : `${repoWebUrl(match, parts)}/${reviewPaths[entry.id]}/${number}`;
  return { hostId: entry.id, instance, repo: parts.join("/"), number, url, label: entry.reviewShortLabel };
}

export function parseGitReviewUrl(input: string, customHosts: readonly CustomGitHostConfig[] = []): LinkedReview | null {
  const address = readAddress(input, false);
  const match = address && locateRepo(address, customHosts);
  if (!match) return null;
  const { entry, parts } = match;
  if (entry.id === "gerrit") {
    const separator = parts.lastIndexOf("+");
    const suffix = parts.slice(separator + 1);
    if (parts[0] !== "c" || separator < 2 || suffix.length > 2 || !suffix.every((part) => /^[1-9]\d*$/.test(part))) return null;
    return reviewReference(match, parts.slice(1, separator), Number(suffix[0]));
  }
  const action = parts.at(-2)?.toLowerCase();
  const number = parts.at(-1) ?? "";
  if (action !== reviewPaths[entry.id].split("/").at(-1) || !/^[1-9]\d*$/.test(number)) return null;
  const offset = action === "merge_requests" && parts.at(-3) === "-" ? 3 : 2;
  return reviewReference(match, parts.slice(0, -offset), Number(number));
}
