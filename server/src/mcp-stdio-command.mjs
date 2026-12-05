import { spawn } from "node:child_process";

const [, , mapping, command, ...args] = process.argv;
const env = { ...process.env };
for (const [name, source] of Object.entries(JSON.parse(mapping))) {
  env[name] = process.env[source];
  delete env[source];
}
const child = spawn(command, args, { env, stdio: "inherit", windowsHide: true });
child.on("error", () => { process.exitCode = 1; });
child.on("exit", code => { process.exitCode = code ?? 1; });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
