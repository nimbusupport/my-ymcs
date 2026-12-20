import assert from "node:assert/strict";
import test from "node:test";
import { createInventorySearch, filterDeviceSearch } from "../public/device-search.js";
import { createCachedLookup } from "../src/lib/cachedLookup.js";

test("searches the loaded inventory by domain, formatted MAC, site and account label", () => {
  const items = [
    { name: "1001.nimbusip.com", mac: "001565aabbcc", sitePath: "Nimbus / Branch A", searchServerLabel: "Europe" },
    { name: "1002.nimbusip.com", mac: "841565aabbcc", searchServerLabel: "US" }
  ];
  for (const query of ["1001.NIMBUSIP", "00:15:65:AA:BB:CC", "00-15-65-aa-bb-cc", "Branch A", "Europe"]) {
    assert.deepEqual(filterDeviceSearch(items, query), [items[0]]);
  }
  assert.deepEqual(filterDeviceSearch(items, "missing"), []);
});

test("concurrent calls share an account load and reuse completed empty results", async () => {
  const calls = [];
  const lookup = createCachedLookup({
    ttlMs: 60_000,
    load: async (account) => {
      calls.push(account);
      return account === "eu" ? [] : ["US device"];
    }
  });
  const first = lookup.get("eu", "eu");
  assert.equal(lookup.get("eu", "eu"), first);
  assert.deepEqual(await first, []);
  assert.deepEqual(await lookup.get("eu", "eu"), []);
  assert.deepEqual(await lookup.get("us", "us"), ["US device"]);
  assert.deepEqual(calls, ["eu", "us"]);
});

test("invalidating an account keeps an older in-flight load from replacing its new data", async () => {
  let finishOld;
  let loadCount = 0;
  const lookup = createCachedLookup({
    ttlMs: 60_000,
    load: () => loadCount++ === 0
      ? new Promise((resolve) => { finishOld = resolve; })
      : ["new device"]
  });
  const oldLoad = lookup.get("eu");
  await Promise.resolve();
  lookup.invalidate("eu");
  assert.deepEqual(await lookup.get("eu"), ["new device"]);
  finishOld(["old device"]);
  await oldLoad;
  assert.deepEqual(await lookup.get("eu"), ["new device"]);
  assert.equal(loadCount, 2);
});

test("site and device filters work independently and together on the loaded inventory", () => {
  const north = { siteName: "North", sitePath: "Main / North", name: "Lobby", description: "Reception",
    mac: "001565aabbcc", wanIp: "203.0.113.7", lanIp: "10.0.0.1", model: "T54W" };
  const south = { siteName: "South", name: "North desk", description: "Reception" };
  const items = [north, south];
  const search = createInventorySearch(items);
  assert.deepEqual(search("north", ""), [north]);
  assert.deepEqual(search("main", "reception"), [north]);
  assert.deepEqual(search("south", "Lobby"), []);
  assert.deepEqual(search("", " NORTH "), [south]);
  assert.deepEqual(search("", "south"), []);
  assert.deepEqual(search("Lobby", ""), []);
  assert.deepEqual(search("", "T54W"), []);
  for (const query of ["Lobby", "00:15:65:AA:BB:CC", "aa-bb-cc", "203.0.113.7", "10.0.0.1"]) {
    assert.deepEqual(search("North", query), [north]);
  }
  assert.deepEqual(search("", "Reception"), items);
  assert.equal(search("", ""), items);
});
