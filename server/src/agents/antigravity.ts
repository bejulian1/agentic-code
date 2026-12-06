import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { AgentRuntimeConfig, AntigravityRuntimeStatus } from "../../../shared/protocol.ts";
import { AppError, asRecord } from "../store-types.ts";
import { expandHome, findCommands } from "./runtime.ts";

const exec = promisify(execFile);
const manifestBase = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const assetBase = "https://storage.googleapis.com/antigravity-public/antigravity-cli/";
export const minVersion = "1.5.1";
const recommendedVersion = "1.5.22";
const assetLimit = 512 * 1024 * 1024;
const versionPattern = /^\d+\.\d+\.\d+$/;
const releaseIdPattern = /^[a-f0-9]{64}$/;

export function releaseTarget(platform: string, arch: string, musl = false): string | null {
  if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) return null;
  return `${platform === "win32" ? "windows" : platform}_${arch === "x64" ? "amd64" : "arm64"}${platform === "linux" && musl ? "_musl" : ""}`;
}

export function parseRelease(input: unknown, platform: string, arch: string, musl = false) {
  const record = asRecord(input);
  const { version, url, sha512 } = record ?? {};
  if (!releaseTarget(platform, arch, musl) || typeof version !== "string" || !versionPattern.test(version) ||
      typeof url !== "string" || typeof sha512 !== "string" || !/^[0-9a-f]{128}$/i.test(sha512)) return null;
  const os = platform === "win32" ? "windows" : platform === "darwin" ? "mac" : "linux";
  const suffix = platform === "linux" && musl ? "_musl" : "";
  const folder = `${platform === "win32" ? "windows" : platform}-${arch === "x64" ? "x64" : "arm"}${suffix ? "-musl" : ""}`;
  const extension = platform === "win32" ? "exe" : "tar.gz";
  const prefix = `${assetBase}${version}-`;
  if (!url.startsWith(prefix)) return null;
  const path = /^\d+\/(.+)$/.exec(url.slice(prefix.length))?.[1];
  if (path !== `${folder}/cli_${os}_${arch}${suffix}.${extension}`) return null;
  return { version, url, sha512: sha512.toLowerCase(), extension };
}

export function compareVersions(a: string, b: string): number {
  const parts = b.split(".").map(Number);
  const deltas = a.split(".").map((value, index) => Number(value) - parts[index]);
  return deltas.find(delta => delta !== 0) ?? 0;
}

async function runtimeVersion(path: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string | null> {
  const { stdout, stderr } = await exec(path, ["--version"], { env, signal, killSignal: "SIGKILL", timeout: 45_000, maxBuffer: 32_768 });
  return (stdout.trim() || stderr.trim()).split(/\r?\n/, 1)[0]?.match(/\b\d+\.\d+\.\d+\b/)?.[0] ?? null;
}

async function smallJson(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 8_192) return;
  return asRecord(JSON.parse(await readFile(path, "utf8")));
}

async function validatedDirectory(path: string) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info && !info.isDirectory()) throw new Error("Ugyldig mappe for Antigravity.");
}

type LocatedRuntime = Pick<AntigravityRuntimeStatus, "source" | "executablePath" | "version">;
type Release = NonNullable<ReturnType<typeof parseRelease>>;
type RuntimeOptions = {
  managedRoot?: string;
  t3Root?: string;
  profileRoot?: string;
  fetcher?: typeof fetch;
  onStatus?: (status: AntigravityRuntimeStatus) => void;
};

export class AntigravityRuntime {
  readonly profileRoot: string;
  private readonly root: string;
  private readonly t3Root: string;
  private readonly fetcher: typeof fetch;
  private readonly onStatus?: RuntimeOptions["onStatus"];
  private readonly platform = process.platform;
  private readonly arch = process.arch;
  private readonly musl = process.platform === "linux" && !asRecord(asRecord(process.report.getReport())?.header)?.glibcVersionRuntime;
  private readonly exe = process.platform === "win32" ? "agy.exe" : "antigravity";
  private readonly shutdown = new AbortController();
  private latest?: { expires: number; promise: Promise<Release | null> };
  private latestRelease: Release | null = null;
  private publishing = Promise.resolve();
  private lookup?: { path: string; expires: number; version: Promise<string | null> };
  private operation?: Promise<void>;
  private installError: string | null = null;
  private phase: AntigravityRuntimeStatus["phase"] = "idle";
  private bytesDownloaded = 0;
  private lastProgress = 0;

  constructor(options: RuntimeOptions = {}) {
    const target = `${this.platform}-${this.arch}`;
    this.root = join(options.managedRoot ?? join(homedir(), ".local/share/agentic-code/tools/antigravity-acp"), target);
    this.t3Root = join(options.t3Root ?? join(homedir(), ".t3/tools/antigravity-acp"), target);
    this.profileRoot = options.profileRoot ?? join(homedir(), ".local/share/agentic-code/profiles/antigravity");
    this.fetcher = options.fetcher ?? fetch;
    this.onStatus = options.onStatus;
  }

  private async managed(root: string): Promise<LocatedRuntime | undefined> {
    try {
      const active = await smallJson(join(root, "active.json"));
      const id = active?.releaseId;
      if (typeof id !== "string" || !releaseIdPattern.test(id)) return;
      const directory = join(root, "versions", id);
      const path = join(directory, this.exe);
      const [actual, realRoot, record] = await Promise.all([
        realpath(path), realpath(root), smallJson(join(directory, ".install-complete.json")),
      ]);
      if (!actual.startsWith(realRoot + sep) || actual !== join(realRoot, "versions", id, this.exe) ||
          record?.releaseId !== id || typeof record.version !== "string" || !versionPattern.test(record.version) ||
          asRecord(record.executable)?.name !== this.exe || !(await findCommands([actual], {})).length) return;
      return { source: root === this.root ? "managed" : "t3-managed", executablePath: path, version: record.version };
    } catch {
      // An incomplete or removed release is skipped during discovery.
    }
  }

  async locate(config: AgentRuntimeConfig, env: NodeJS.ProcessEnv): Promise<LocatedRuntime> {
    const missing: LocatedRuntime = { source: "missing", executablePath: null, version: null };
    let source: LocatedRuntime["source"] = "override";
    if (!config.binaryPath) {
      const managed = await this.managed(this.root) ?? await this.managed(this.t3Root);
      if (managed) return managed;
      source = "path";
    }
    const [path] = await findCommands(config.binaryPath ? [config.binaryPath] : ["agy"], env);
    if (!path) return missing;
    if (this.lookup?.path !== path || this.lookup.expires <= Date.now()) {
      const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(12_000)]);
      const version = runtimeVersion(path, env, signal).catch(() => null);
      this.lookup = { path, expires: Date.now() + 30_000, version };
    }
    return { source, executablePath: path, version: await this.lookup.version };
  }

  private getLatest(): Promise<Release | null> {
    if (this.latest && this.latest.expires > Date.now()) return this.latest.promise;
    const promise = (async () => {
      const target = releaseTarget(this.platform, this.arch, this.musl);
      if (!target) return null;
      const response = await this.fetcher(`${manifestBase}/${target}.json`, {
        redirect: "error", signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(5_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return parseRelease(await response.json(), this.platform, this.arch, this.musl);
    })().catch(() => null);
    this.latest = { expires: Date.now() + 5 * 60_000, promise };
    void promise.then(release => {
      if (this.latest?.promise !== promise) return;
      this.latestRelease = release;
      if (!release) this.latest.expires = Date.now() + 15_000;
    });
    return promise;
  }

  async status(config: AgentRuntimeConfig, env: NodeJS.ProcessEnv, checkUpdate = true): Promise<AntigravityRuntimeStatus> {
    const [runtime, release, own] = await Promise.all([
      this.locate(config, env), checkUpdate ? this.getLatest() : this.latestRelease, this.managed(this.root),
    ]);
    return {
      ...runtime, latestVersion: release?.version ?? null, phase: this.phase, bytesDownloaded: this.bytesDownloaded,
      canRemove: Boolean(own || await lstat(this.root).then(info => info.isDirectory()).catch(() => false)),
      updateAvailable: Boolean(release && runtime.version && compareVersions(release.version, runtime.version) > 0),
      installing: this.phase !== "idle", installError: this.installError,
      minimumVersion: minVersion, recommendedVersion,
      supportedVersion: Boolean(runtime.version && compareVersions(runtime.version, minVersion) >= 0),
    };
  }

  private publish(config: AgentRuntimeConfig, env: NodeJS.ProcessEnv) {
    if (!this.onStatus) return;
    const phase = this.phase;
    const bytesDownloaded = this.bytesDownloaded;
    const installError = this.installError;
    this.publishing = this.publishing.then(async () => {
      const status = await this.status(config, env, false);
      this.onStatus?.({ ...status, phase, bytesDownloaded, installError, installing: phase !== "idle" });
    }).catch(() => {});
  }

  install(config: AgentRuntimeConfig, env: NodeJS.ProcessEnv): void {
    if (this.operation) throw new AppError(409, "runtime_busy", "Antigravity-oppsettet er allerede i gang.");
    this.installError = null;
    this.bytesDownloaded = 0;
    this.lastProgress = 0;
    this.latest = undefined;
    this.phase = "checking";
    this.publish(config, env);
    this.operation = this.installRelease(config, env).catch(error => {
      this.installError = error instanceof AppError ? error.message : "Kunne ikke installere Antigravity. Kontroller nettverk og diskplass.";
    }).finally(() => {
      this.phase = "idle";
      this.operation = undefined;
      this.publish(config, env);
    });
  }

  private async installRelease(config: AgentRuntimeConfig, env: NodeJS.ProcessEnv) {
    const asset = await this.getLatest();
    if (!asset || compareVersions(asset.version, minVersion) < 0) {
      throw new AppError(409, "release_unavailable", "Fant ingen støttet Antigravity-utgave for denne maskinen.");
    }
    const id = asset.sha512.slice(0, 64);
    const versions = join(this.root, "versions");
    for (const dir of [dirname(this.root), this.root, versions]) await validatedDirectory(dir);
    await mkdir(versions, { recursive: true, mode: 0o700 });
    const staged = await mkdtemp(join(versions, ".install-"));
    const archive = join(staged, "download");
    const executable = join(staged, this.exe);
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(5 * 60_000)]);
    const setPhase = (phase: AntigravityRuntimeStatus["phase"]) => {
      this.phase = phase;
      this.publish(config, env);
    };
    try {
      setPhase("downloading");
      const response = await this.fetcher(asset.url, { redirect: "error", signal });
      if (!response.ok || !response.body) throw new Error("Kunne ikke laste ned Antigravity.");
      if (Number(response.headers.get("content-length")) > assetLimit) {
        await response.body.cancel();
        throw new Error("Antigravity-pakken er for stor.");
      }
      const hash = createHash("sha512");
      const digest = new Transform({
        transform: (data: Buffer, _encoding, callback) => {
          this.bytesDownloaded += data.length;
          if (this.bytesDownloaded > assetLimit) return callback(new Error("Antigravity-pakken er for stor."));
          hash.update(data);
          if (Date.now() - this.lastProgress >= 500) {
            this.lastProgress = Date.now();
            this.publish(config, env);
          }
          callback(null, data);
        },
      });
      await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), digest,
        createWriteStream(archive, { flags: "wx", mode: 0o600 }), { signal });
      if (hash.digest("hex") !== asset.sha512) {
        throw new AppError(409, "invalid_checksum", "Kontrollsummen for Antigravity stemmer ikke.");
      }
      setPhase("extracting");
      if (asset.extension === "exe") await rename(archive, executable);
      else {
        await this.extract(archive, executable, signal);
        await rm(archive);
      }
      if (this.platform !== "win32") await chmod(executable, 0o755);
      setPhase("verifying");
      const reported = await runtimeVersion(executable, env, signal).catch(() => null);
      if (reported !== asset.version) {
        throw new AppError(409, "runtime_invalid", "Den nedlastede Antigravity-utgaven kunne ikke bekreftes.");
      }
      const record = { releaseId: id, version: asset.version, executable: { name: this.exe, bytes: (await lstat(executable)).size } };
      await writeFile(join(staged, ".install-complete.json"), JSON.stringify(record), { mode: 0o600 });
      const destination = join(versions, id);
      await rename(staged, destination).catch(async (error: NodeJS.ErrnoException) => {
        if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code ?? "")) throw error;
        await validatedDirectory(destination);
        const existing = await smallJson(join(destination, ".install-complete.json"));
        const binary = await lstat(join(destination, this.exe));
        if (existing?.releaseId !== id || !binary.isFile() || binary.size !== record.executable.bytes) throw error;
      });
      await atomicJson(join(this.root, "active.json"), { releaseId: id });
      for (const entry of await readdir(versions, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === id) continue;
        const path = join(versions, entry.name);
        const staleInstall = entry.name.startsWith(".install-") &&
          (await lstat(path)).mtimeMs < Date.now() - 24 * 60 * 60_000;
        if (releaseIdPattern.test(entry.name) || staleInstall) await rm(path, { recursive: true, force: true });
      }
    } finally {
      await rm(staged, { recursive: true, force: true });
    }
  }

  private async extract(archive: string, executable: string, signal: AbortSignal) {
    const options = { signal, maxBuffer: 16_384, timeout: 30_000 };
    const [{ stdout: names }, { stdout: types }] = await Promise.all([
      exec("tar", ["-tzf", archive], options), exec("tar", ["-tvzf", archive], options),
    ]);
    if (names.trim() !== this.exe || !types.startsWith("-") || types.trim().split("\n").length !== 1) {
      throw new AppError(409, "archive_invalid", "Antigravity-pakken må inneholde én kjørbar fil.");
    }
    const child = spawn("tar", ["-xOzf", archive, this.exe], { stdio: ["ignore", "pipe", "ignore"], signal });
    const exited = new Promise<void>((done, fail) => {
      child.once("error", fail);
      child.once("close", code => code === 0 ? done() : fail(new Error("Kunne ikke pakke ut Antigravity.")));
    });
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > assetLimit) return callback(new Error("Den kjørbare Antigravity-filen er for stor."));
        callback(null, chunk);
      },
    });
    try {
      await Promise.all([exited, pipeline(child.stdout, limit, createWriteStream(executable, { flags: "wx", mode: 0o700 }), { signal })]);
    } catch (error) {
      child.kill("SIGKILL");
      await exited.catch(() => {});
      throw error;
    }
  }

  async remove(): Promise<void> {
    if (this.operation) throw new AppError(409, "runtime_busy", "Antigravity-oppsettet er allerede i gang.");
    const removal = (async () => {
      await validatedDirectory(dirname(this.root));
      await validatedDirectory(this.root);
      await rm(this.root, { force: true, recursive: true });
      this.installError = null;
      this.bytesDownloaded = 0;
    })();
    this.operation = removal;
    try { await removal; } finally { this.operation = undefined; }
  }

  async close() {
    this.shutdown.abort();
    await this.operation?.catch(() => {});
    await this.publishing;
  }
}

async function atomicJson(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

const methodNames = {
  "google-account": "oauth-personal", "gemini-enterprise": "oauth-business",
  "gemini-api-key": "gemini-api-key", "vertex-ai": "agent-platform",
} as const;

const isolatedKeys = new Set([
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI", "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH", "GEMINI_HOME", "ANTIGRAVITY_API_KEY",
  "BROWSER", "CHROME_CRASHPAD_PIPE_NAME", "ELECTRON_RUN_AS_NODE", "SSH_CONNECTION", "SSH_CLIENT",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_ACP_FORCE_FILE_STORAGE",
]);

export function antigravityProfile(root: string, config: AgentRuntimeConfig): string {
  const base = resolve(expandHome(config.shadowHomePath || config.homePath || root, homedir()));
  const method = config.authMethod ?? "google-account";
  return method === "google-account" ? base : join(base, method);
}

function browserCommand(): string | undefined {
  const executable = process.platform === "win32" ? process.execPath.replaceAll("\\", "/") : process.execPath;
  const source = 'process.stderr.write(String(process.argv[1]) + "\\n")';
  if (executable.includes("%s") || /[\r\n]/.test(executable) || executable.includes(process.platform === "win32" ? ";" : ":")) return;
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  return [executable, "-e", source, "--", "%s"].map(quote).join(" ");
}

export function antigravityEnvironment(base: NodeJS.ProcessEnv, profile: string, config: AgentRuntimeConfig, key?: string, isolated = false): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(base).filter(([name]) => !isolatedKeys.has(name.toUpperCase())));
  const method = config.authMethod ?? "google-account";
  Object.assign(env, {
    GEMINI_HOME: profile, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    PYTHONUNBUFFERED: "1", BROWSER: browserCommand(),
    ...(process.platform === "linux" && !base.SSL_CERT_FILE && !base.SSL_CERT_DIR && {
      SSL_CERT_FILE: process.env.SSL_CERT_FILE ?? (process.env.SSL_CERT_DIR ? undefined : "/etc/ssl/certs/ca-certificates.crt"),
    }),
  });
  if (method === "gemini-api-key" && key) env.GEMINI_API_KEY = key;
  if (method === "vertex-ai") {
    if (key) env.GOOGLE_API_KEY = key;
    else env.GOOGLE_APPLICATION_CREDENTIALS = base.GOOGLE_APPLICATION_CREDENTIALS ?? (isolated ? undefined : process.env.GOOGLE_APPLICATION_CREDENTIALS);
  }
  return env;
}

export function antigravityAuthIssue(config: AgentRuntimeConfig, key: string | undefined): string | undefined {
  const gcp = config.gcpProject && config.gcpLocation;
  if (config.authMethod === "gemini-enterprise" && !gcp) return "Gemini Enterprise krever GCP-prosjekt og GCP-region.";
  if (config.authMethod === "gemini-api-key" && !key) return "Legg inn en Gemini API-nøkkel i leverandøroppsettet.";
  if (config.authMethod === "vertex-ai" && !key && !gcp) return "Vertex AI krever en API-nøkkel eller GCP-prosjekt og GCP-region med standard påloggingsinformasjon.";
}

export async function prepareAntigravityProfile(profile: string, config: AgentRuntimeConfig): Promise<string[]> {
  const directory = join(profile, "antigravity-acp");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await validatedDirectory(directory);
  if (process.platform !== "win32") await chmod(directory, 0o700);
  await atomicJson(join(directory, "settings.json"), {
    auth: { type: methodNames[config.authMethod ?? "google-account"] },
    gcp: { project: config.gcpProject, location: config.gcpLocation },
  });
  return ["acp", "--gemini-dir", profile, "--app-data-dir", "antigravity-acp"];
}

export async function clearAntigravityLogin(profile: string) {
  const directory = join(profile, "antigravity-acp");
  await validatedDirectory(directory);
  try {
    await rm(join(directory, "acp_token.json"));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new AppError(409, "logout_failed", "Kunne ikke fjerne den lagrede påloggingen fra Antigravity-profilen.");
  }
}
