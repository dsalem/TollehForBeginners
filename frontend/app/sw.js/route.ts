import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

// Next prerenders this route after compiling all client assets. Include lazy
// chunks as well as the initial page so even the first board can open offline.
export const dynamic = "force-static";

export async function GET() {
  const headers = {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-cache",
  };
  if (process.env.NODE_ENV === "development") {
    // Retire a production worker left on the same localhost port.
    return new Response(
      'self.skipWaiting(); self.onactivate = event => event.waitUntil(self.registration.unregister());',
      { headers },
    );
  }

  const dist = join(process.cwd(), ".next");
  const [id, files, worker] = await Promise.all([
    readFile(join(dist, "BUILD_ID"), "utf8"),
    readdir(join(dist, "static"), { recursive: true }),
    readFile(join(process.cwd(), "app/sw.js/worker.js"), "utf8"),
  ]);
  const assets = files
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => /^(chunks\/.+\.js|css\/.+\.css|media\/.+\.[^/]+)$/.test(path))
    .sort()
    .map((path) => "/_next/static/" + path);
  const manifest = { build: id.trim(), assets };
  return new Response(`const shell = ${JSON.stringify(manifest)};\n${worker}`, { headers });
}
