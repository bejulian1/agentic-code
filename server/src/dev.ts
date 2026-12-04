import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createServer as createVite } from "vite";
import { listenLocal } from "./index.ts";

const api = listenLocal();
await once(api, "listening");
const address = api.address();
if (address && typeof address !== "string") process.env.PORT = String(address.port);
try {
  const target = "http://127.0.0.1:" + process.env.PORT;
  const vite = await createVite({
    configFile: fileURLToPath(new URL("../../web/vite.config.ts", import.meta.url)),
    server: { proxy: { "/favicon.ico": { target }, "/favicon.svg": { target } } },
  });
  try {
    await vite.listen();
    vite.printUrls();
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, async () => {
        await Promise.all([api.close(), vite.close()]);
      });
    }
  } catch (error) {
    await vite.close();
    throw error;
  }
} catch (error) {
  await api.close();
  throw error;
}
