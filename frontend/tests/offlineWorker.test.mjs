import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const worker = await readFile(new URL("../app/sw.js/worker.js", import.meta.url), "utf8");
const origin = "https://tolleh.example";
const lazyChunk = "/_next/static/chunks/50.12345.js";

function setup(html = "<html>build-2</html>") {
  const handlers = {};
  const names = new Set(["tolleh-shell-build-1", "unrelated"]);
  const files = new Map();
  const cache = {
    async addAll(requests) {
      for (const request of requests) {
        const path = new URL(request.url).pathname;
        files.set(path, new Response(path === "/" ? html : path));
      }
    },
    async match(path) { return files.get(path)?.clone(); },
    async keys() { return [...files.keys()]; },
  };
  const caches = {
    async open(name) { names.add(name); return cache; },
    async delete(name) { names.delete(name); },
    async keys() { return [...names]; },
    async match(path, { cacheName }) {
      assert.equal(cacheName, "tolleh-shell-build-2");
      return cache.match(path);
    },
  };
  let claimed = false;
  runInNewContext(worker, {
    shell: { build: "build-2", assets: [lazyChunk] },
    self: {
      location: { origin },
      addEventListener(name, handler) { handlers[name] = handler; },
      clients: { async claim() { claimed = true; } },
    },
    URL,
    Request: class extends Request {
      constructor(path, init) { super(new URL(path, origin), init); }
    },
    caches,
    fetch() { throw new Error("Offline"); },
  });
  function dispatch(name, props) {
    let result;
    handlers[name]({
      waitUntil(promise) { result = promise; },
      respondWith(promise) { result = promise; },
      ...props,
    });
    return result;
  }
  function request(path, mode = "cors", method = "GET") {
    return dispatch("fetch", { request: { url: new URL(path, origin).href, mode, method } });
  }
  async function ready() {
    let status;
    await dispatch("message", {
      data: "tolleh-offline-status",
      source: { postMessage(message) { status = message.ready; } },
    });
    return status;
  }
  return { files, names, dispatch, request, ready, claimed: () => claimed };
}

test("cold navigation and the first lazy board load work without a network", async () => {
  const app = setup();
  await app.dispatch("install");
  assert.equal(app.claimed(), false);
  assert.ok(app.names.has("tolleh-shell-build-1"));
  await app.dispatch("activate");
  assert.equal(app.claimed(), true);
  assert.deepEqual([...app.names], ["unrelated", "tolleh-shell-build-2"]);
  assert.equal(await app.ready(), true);
  assert.match(await (await app.request("/?from=home", "navigate")).text(), /build-2/);
  assert.equal(await (await app.request(lazyChunk + "?dpl=example")).text(), lazyChunk);
  assert.equal(await (await app.request("/icon.png?hash")).text(), "/icon.png");
  app.files.delete(lazyChunk);
  assert.equal(await app.ready(), false);
});

test("a mismatched document cannot displace the previous working cache", async () => {
  const app = setup("<html>build-3</html>");
  await assert.rejects(app.dispatch("install"), /build changed/);
  assert.deepEqual([...app.names], ["tolleh-shell-build-1", "unrelated"]);
});

test("game APIs, external requests and component payloads pass straight through", () => {
  const app = setup();
  assert.equal(app.request("/games/uuid"), undefined);
  assert.equal(app.request("/?_rsc=123"), undefined);
  assert.equal(app.request("/manifest.webmanifest", "cors", "POST"), undefined);
  assert.equal(app.request("https://server.example/", "navigate"), undefined);
  assert.equal(app.request("/_next/static/chunks/unknown.js"), undefined);
});
