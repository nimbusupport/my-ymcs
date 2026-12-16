import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSiteProvisioning, MANAGED_SITE_DESCRIPTION } from "../src/lib/siteProvisioning.js";

test("new site configuration is recovered and pushed as each phone comes online", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ymcs-site-config-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests = [];
  const createdConfigurations = [];
  const configurationDetails = new Map();
  let rejectNextPush = false;
  let rejectNextUpdate = false;
  let siteDescription = "Original description";
  const devices = [
    { id: "single-phone", siteId: "new-site", modelId: "model-a", deviceStatus: "offline" },
    { id: "batch-phone", siteId: "new-site", modelId: "model-a", deviceStatus: "pending" },
    { id: "different-model-phone", siteId: "new-site", modelId: "model-b", deviceStatus: "offline" },
    { id: "another-site-phone", siteId: "different-site", modelId: "model-a", deviceStatus: "online" }
  ];
  const ymcs = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    requests.push({ path: req.url, body, method: req.method });
    const send = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    switch (req.url) {
      case "/v2/token":
        send(200, { access_token: "test-token", expires_in: 7200 });
        break;
      case "/v2/dm/sites/new-site":
        if (req.method === "PATCH") {
          siteDescription = body.Description;
          res.writeHead(204).end();
        } else {
          send(200, { id: "new-site", name: "1001", Description: siteDescription });
        }
        break;
      case "/v2/dm/sites/different-site":
        send(200, { id: "different-site", name: "Another site" });
        break;
      case "/v2/dm/sites/remote-only-site":
        send(200, { id: "remote-only-site", name: "1002", Description: MANAGED_SITE_DESCRIPTION });
        break;
      case "/v2/dm/siteConfigs":
        configurationDetails.set(body.modelId, { ...body, id: body.modelId });
        createdConfigurations.push({
          id: body.modelId,
          name: body.name,
          siteId: body.siteId,
          deviceType: body.deviceType,
          modelId: body.modelId
        });
        // YMCS saved the configuration, but the caller did not receive its ID.
        if (body.modelId === "model-a") res.destroy();
        else send(201, { id: body.modelId });
        break;
      case "/v2/dm/siteConfigs/model-a":
        if (req.method === "PATCH") {
          if (rejectNextUpdate) {
            rejectNextUpdate = false;
            res.writeHead(503).end();
          } else {
            configurationDetails.set("model-a", { ...body, id: "model-a" });
            res.writeHead(204).end();
          }
        } else {
          send(200, configurationDetails.get("model-a"));
        }
        break;
      case "/v2/dm/listSiteConfigs":
        send(200, { total: createdConfigurations.length, data: createdConfigurations });
        break;
      case "/v2/dm/listDevices":
        // Include the full set to exercise the application's scope/status checks.
        send(200, { total: devices.length, data: devices });
        break;
      case "/v2/dm/siteConfigs/model-a/push":
      case "/v2/dm/siteConfigs/model-b/push":
        res.writeHead(rejectNextPush ? 503 : 204).end();
        rejectNextPush = false;
        break;
      default:
        send(404, {});
    }
  });
  ymcs.listen(0, "127.0.0.1");
  await once(ymcs, "listening");
  t.after(() => new Promise((resolve) => ymcs.close(resolve)));
  const env = {
    YMCS_BASE_URL: `http://127.0.0.1:${ymcs.address().port}`,
    YMCS_ACCESS_KEY_ID: "test-key",
    YMCS_ACCESS_KEY_SECRET: "test-secret"
  };
  let currentTime = Date.parse("2026-12-10T17:51:00+02:00");
  const options = { directory, environments: [env], now: () => currentTime };
  const firstRun = createSiteProvisioning(options);

  await firstRun.registerSite({ siteId: "new-site", name: "1001" }, env);
  await firstRun.poll();
  assert.equal(requests.length, 0);
  const enrolled = devices.map((device, index) => ({
    ...device,
    mac: `00112233445${index}`,
    sn: `serial-${index}`
  }));
  const message = await firstRun.configureAddedDevices(enrolled, env);
  assert.match(message, /Site configuration "NimbusIP Phone Defaults 1001" is pending/);
  assert.match(message, /Site configuration "NimbusIP Phone Defaults 1001 - model-b" was created in YMCS/);
  assert.equal(await firstRun.configureAddedDevices(enrolled, env), "");
  const creates = () => requests.filter((request) => request.path === "/v2/dm/siteConfigs");
  const configuration = creates().find((request) => request.body.modelId === "model-a").body;
  assert.equal(configuration.siteId, "new-site");
  assert.equal(configuration.name, "NimbusIP Phone Defaults 1001");
  assert.equal(configuration.deviceType, 1);
  assert.equal(creates().find((request) => request.body.modelId === "model-b").body.name,
    "NimbusIP Phone Defaults 1001 - model-b");
  assert.match(configuration.content, /^#!version:1\.0\.0\.1/m);
  assert.match(configuration.content, /^features\.pickup\.direct_pickup_code = \*\*$/m);
  assert.match(configuration.content, /^lang\.gui = Hebrew$/m);
  assert.match(configuration.content, /\/hardware\/autop\/\$MAC\.boot/m);
  assert.equal(configuration.content.match(/^security\.user_password = /gm).length, 2);
  const accountSettings = Object.fromEntries(
    configuration.content
      .split("\n")
      .filter((line) => line.startsWith("account."))
      .map((line) => line.split(" = "))
  );
  assert.deepEqual(accountSettings, {
    "account.1.codec.pcmu.enable": "0",
    "account.1.codec.pcma.priority": "1",
    "account.1.codec.g729.enable": "0",
    "account.1.codec.g722.enable": "0",
    "account.1.codec.pcma.enable": "1",
    "account.1.codec.g726_16.enable": "0",
    "account.1.codec.g726_24.enable": "0",
    "account.1.codec.g726_32.enable": "0",
    "account.1.codec.g726_40.enable": "0",
    "account.1.codec.ilbc.enable": "0",
    "account.1.codec.opus.enable": "0",
    "account.1.enable": "1",
    "account.1.outbound_proxy_enable": "1",
    "account.1.sip_server.1.expires": "600"
  });

  const restarted = createSiteProvisioning(options);
  const pushes = () => requests.filter((request) => request.path === "/v2/dm/siteConfigs/model-a/push");
  await restarted.poll();
  assert.equal(pushes().length, 0);
  const files = await readdir(directory);
  const [jobFile, job] = (await Promise.all(files.map(async (file) => [
    file, JSON.parse(await readFile(path.join(directory, file), "utf8"))
  ]))).find(([, item]) => item.modelId === "model-a");
  assert.deepEqual(job.oneTimePush, {
    name: "One Time Push 1001 (model-a)",
    runAt: Date.parse("2026-12-10T17:54:00+02:00")
  });
  assert.equal(creates().length, 2);
  const deviceRequest = requests.find((request) => request.path === "/v2/dm/listDevices" && request.body.filter.modelId === "model-a");
  assert.deepEqual(deviceRequest.body.filter, { siteId: "new-site", modelId: "model-a", deviceType: 1, deviceStatus: 1 });

  devices[2].deviceStatus = "online";
  await restarted.poll();
  assert.equal(pushes().length, 0);
  assert.equal(requests.filter((request) => request.path === "/v2/dm/siteConfigs/model-b/push").length, 1);
  devices[2].deviceStatus = "offline";
  devices[0].deviceStatus = "online";
  await restarted.poll();
  assert.deepEqual(pushes(), [{ path: "/v2/dm/siteConfigs/model-a/push", body: null, method: "POST" }]);

  const nextRun = createSiteProvisioning(options);
  await nextRun.poll();
  assert.equal(pushes().length, 1);
  devices[1].deviceStatus = "online";
  await nextRun.poll();
  await nextRun.poll();
  assert.equal(pushes().length, 2);

  currentTime += 179_999;
  await nextRun.poll();
  assert.equal(pushes().length, 2);

  currentTime += 1;
  devices[0].deviceStatus = "offline";
  devices[1].deviceStatus = "offline";
  await nextRun.poll();
  assert.equal(pushes().length, 2);

  devices[1].deviceStatus = "online";
  rejectNextPush = true;
  await createSiteProvisioning(options).poll();
  assert.equal(JSON.parse(await readFile(path.join(directory, jobFile), "utf8")).oneTimePush.submittedAt, undefined);
  await nextRun.poll();
  await nextRun.poll();
  assert.equal(pushes().length, 4);
  assert.equal(JSON.parse(await readFile(path.join(directory, jobFile), "utf8")).oneTimePush.submittedAt, currentTime);

  await nextRun.registerSite({ siteId: "new-site", name: "1001" }, env, { reused: true });
  assert.equal(siteDescription, `Original description\n${MANAGED_SITE_DESCRIPTION}`);
  const freshDirectory = await mkdtemp(path.join(os.tmpdir(), "ymcs-fresh-instance-"));
  t.after(() => rm(freshDirectory, { recursive: true, force: true }));
  const freshInstance = createSiteProvisioning({ ...options, directory: freshDirectory });
  assert.match(await freshInstance.configureAddedDevices([enrolled[2]], env), /already exists in YMCS/);
  assert.equal(creates().length, 2);
  const remoteOnlyDevice = { ...enrolled[2], siteId: "remote-only-site", modelId: "model-c", boundLineIds: [1, 2] };
  assert.match(await freshInstance.configureAddedDevices([remoteOnlyDevice], env),
    /Site configuration "NimbusIP Phone Defaults 1002" was created in YMCS/);
  assert.equal(creates().at(-1).body.siteId, "remote-only-site");
  assert.equal(creates().at(-1).body.modelId, "model-c");
  const line2Settings = Object.entries(accountSettings).map(([key, value]) => `${key.replace("account.1.", "account.2.")} = ${value}`);
  assert.deepEqual(creates().at(-1).body.content.split("\n").filter((line) => line.startsWith("account.2.")), line2Settings);
  assert.doesNotMatch(creates().at(-1).body.content, /^account\.3\./m);
  assert.doesNotMatch(creates().find((request) => request.body.modelId === "model-b").body.content, /^account\.2\./m);

  const original = configurationDetails.get("model-a");
  original.content += "custom.setting = keep\naccount.2.codec.pcmu.enable=1\n";
  original.Description = "Keep description";
  const multiLineDevice = { ...enrolled[0], boundLineIds: [1, 2] };
  rejectNextUpdate = true;
  assert.match(await nextRun.configureAddedDevices([multiLineDevice], env), /update to site configuration .* is pending/);
  assert.equal(pushes().length, 4);
  await createSiteProvisioning(options).poll();
  const updated = configurationDetails.get("model-a");
  const actualLine2 = updated.content.split("\n").filter((line) => line.startsWith("account.2."));
  assert.deepEqual(actualLine2.map((line) => line.replace(/\s*=\s*/, " = ")).sort(), [...line2Settings].sort());
  assert.match(updated.content, /^custom\.setting = keep$/m);
  assert.equal(updated.Description, "Keep description");
  assert.equal(pushes().length, 5);
  assert.equal(await nextRun.configureAddedDevices([multiLineDevice], env), "");
  assert.equal(requests.filter(({ path, method }) => path === "/v2/dm/siteConfigs/model-a" && method === "PATCH").length, 2);

  const existingSiteDevice = { ...enrolled[3], modelId: "model-d" };
  assert.equal(await freshInstance.configureAddedDevices([existingSiteDevice], env), "");
  const explicit = { allowExistingSite: true };
  assert.match(await freshInstance.configureAddedDevices([existingSiteDevice, existingSiteDevice], env, explicit),
    /Site configuration "NimbusIP Phone Defaults Another site" was created in YMCS/);
  assert.equal(creates().at(-1).body.siteId, "different-site");
  assert.equal(creates().at(-1).body.modelId, "model-d");
  assert.match(await freshInstance.configureAddedDevices([existingSiteDevice], env, explicit), /already exists in YMCS/);
  assert.equal(await freshInstance.configureAddedDevices([{ ...existingSiteDevice, modelId: "model-e" }], env), "");
  assert.equal(creates().filter((request) => request.body.siteId === "different-site").length, 1);
});
