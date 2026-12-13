import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAddDeviceRequest,
  buildAddSiteRequest,
  buildAddSipAccountRequest,
  buildBatchAddDevicesRequest,
  buildBindAccountsRequest,
  buildListAccountsRequest,
  buildListDevicesRequest,
  buildListModelsRequest,
  buildListSitesRequest,
  buildTokenRequest,
  extractYmcsMessage,
  listSites,
  normalizeMac,
  validateSipAccountInput,
  validateDeviceInput
} from "../src/lib/ymcsClient.js";

const sampleEnv = {
  YMCS_BASE_URL: "eu-api.ymcs.yealink.com",
  YMCS_ACCESS_KEY_ID: "key-123",
  YMCS_ACCESS_KEY_SECRET: "secret-456",
  YMCS_REGION: "EU"
};

test("listSites caps requests at 100 and retrieves every page", async (t) => {
  const sites = Array.from({ length: 130 }, (_, index) => ({ id: `site-${index}` }));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    if (url.endsWith("/v2/token")) {
      return Response.json({ access_token: "site-list-token", expires_in: 3600 });
    }
    const { skip, limit } = JSON.parse(request.body);
    requests.push({ skip, limit });
    if (limit > 100) {
      return Response.json({ message: "invalid parameter: Limit" }, { status: 400 });
    }
    const pageSize = skip === 0 ? limit : 20;
    return Response.json({ total: sites.length, data: sites.slice(skip, skip + pageSize) });
  });

  const result = await listSites({ limit: 500 }, { ...sampleEnv, YMCS_ACCESS_KEY_ID: "site-list-key" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items, sites);
  assert.deepEqual(requests, [
    { skip: 0, limit: 100 },
    { skip: 100, limit: 100 },
    { skip: 120, limit: 100 }
  ]);
});

test("normalizeMac strips separators and lowercases", () => {
  assert.equal(normalizeMac("AA:BB-CC.dd EEff"), "aabbccddeeff");
});

test("validateDeviceInput requires serial number", () => {
  assert.throws(
    () => validateDeviceInput({ mac: "aabbccddeeff", modelId: "model-id-1" }),
    /Machine ID/
  );
});

test("buildTokenRequest builds Basic auth request for client credentials", () => {
  const request = buildTokenRequest(sampleEnv, {
    timestamp: 1730000000000,
    nonce: "nonce-123"
  });

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/token");
  assert.deepEqual(request.body, { grant_type: "client_credentials" });
  assert.equal(request.headers.Authorization, "Basic a2V5LTEyMzpzZWNyZXQtNDU2");
  assert.equal(request.headers.timestamp, "1730000000000");
  assert.equal(request.headers.nonce, "nonce-123");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("buildAddDeviceRequest builds bearer-token request", () => {
  const request = buildAddDeviceRequest(
    {
      name: "Lobby Phone",
      mac: "AA:BB:CC:DD:EE:FF",
      sn: "SN-12345",
      modelId: "61e659e4d78d42ebada88ef1eb751b64",
      siteId: "site-1"
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/devices");
  assert.equal(request.body.mac, "aabbccddeeff");
  assert.equal(request.body.sn, "SN-12345");
  assert.equal(request.body.deviceType, 1);
  assert.equal(request.body.modelId, "61e659e4d78d42ebada88ef1eb751b64");
  assert.equal(request.body.name, "Lobby Phone");
  assert.equal(request.body.siteId, "site-1");
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers.nonce, "nonce-123");
  assert.equal(request.headers.timestamp, "1730000000000");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("buildBatchAddDevicesRequest builds YMCS batch payload", () => {
  const request = buildBatchAddDevicesRequest(
    {
      devices: [
        {
          name: "Lobby Phone",
          mac: "AA:BB:CC:DD:EE:FF",
          sn: "SN-12345",
          modelId: "61e659e4d78d42ebada88ef1eb751b64"
        },
        {
          name: "Warehouse",
          mac: "11:22:33:44:55:66",
          sn: "SN-999",
          modelId: "1549deee08c940faa861c60d764ab0cd",
          siteId: "site-2"
        }
      ]
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/addDevices");
  assert.equal(request.body.length, 2);
  assert.equal(request.body[0].mac, "aabbccddeeff");
  assert.equal(request.body[1].siteId, "site-2");
  assert.equal(request.headers.Authorization, "Bearer token-789");
});

test("buildListModelsRequest targets YMCS models endpoint without site info", () => {
  const request = buildListModelsRequest(
    {
      deviceType: 1,
      siteId: "site-should-not-be-used"
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/models?deviceType=1");
  assert.equal(request.bodyJson, "");
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers.nonce, "nonce-123");
  assert.equal(request.headers.timestamp, "1730000000000");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["Content-Type"], undefined);
});

test("buildListSitesRequest targets YMCS site list endpoint", () => {
  const request = buildListSitesRequest(
    {
      skip: 0,
      limit: 250,
      autoCount: true
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/listSites");
  assert.deepEqual(request.body, {
    skip: 0,
    limit: 100,
    autoCount: true
  });
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers.nonce, "nonce-123");
  assert.equal(request.headers.timestamp, "1730000000000");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("buildAddSiteRequest builds YMCS create site payload", () => {
  const request = buildAddSiteRequest(
    {
      name: "Branch 1002",
      parentId: "edihwhhe",
      description: "Auto-created during device add"
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/sites");
  assert.deepEqual(request.body, {
    name: "Branch 1002",
    parentId: "edihwhhe",
    Description: "Auto-created during device add"
  });
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("buildListDevicesRequest targets YMCS device list endpoint", () => {
  const request = buildListDevicesRequest(
    {
      skip: 0,
      limit: 200,
      siteId: "site-2"
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/listDevices");
  assert.deepEqual(request.body, {
    skip: 0,
    limit: 200,
    autoCount: true,
    siteId: "site-2"
  });
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("validateSipAccountInput requires register name, username, password, and server 1 host", () => {
  assert.throws(
    () => validateSipAccountInput({ username: "1000", password: "secret" }),
    /Register Name/
  );
  assert.throws(
    () => validateSipAccountInput({ registerName: "1000", password: "secret", sipServer1: { host: "pbx.local" } }),
    /Username/
  );
  assert.throws(
    () => validateSipAccountInput({ registerName: "1000", username: "1000", sipServer1: { host: "pbx.local" } }),
    /Password/
  );
});

test("buildAddSipAccountRequest builds SIP account create payload", () => {
  const request = buildAddSipAccountRequest(
    {
      registerName: "1000",
      username: "1000",
      password: "secret",
      label: "Front Desk",
      displayName: "Front Desk",
      remark: "Lobby phone",
      siteId: "site-1",
      sipServer1: {
        host: "6437.nimbusip.com",
        port: 5060
      }
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/sipAccounts");
  assert.deepEqual(request.body, {
    registerName: "1000",
    username: "1000",
    password: "secret",
    label: "Front Desk",
    displayName: "Front Desk",
    remark: "Lobby phone",
    siteId: "site-1",
    sipServer1: {
      host: "6437.nimbusip.com",
      port: 5060
    }
  });
  assert.equal(request.headers.Authorization, "Bearer token-789");
  assert.equal(request.headers["Content-Type"], "application/json;charset=UTF-8");
});

test("buildListAccountsRequest targets YMCS account list endpoint", () => {
  const request = buildListAccountsRequest(
    {
      skip: 0,
      limit: 100,
      username: "1000"
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/listAccounts");
  assert.deepEqual(request.body, {
    skip: 0,
    limit: 100,
    autoCount: true,
    filter: {
      username: "1000"
    }
  });
});

test("buildBindAccountsRequest targets YMCS device account binding endpoint", () => {
  const request = buildBindAccountsRequest(
    {
      deviceId: "device-1",
      accounts: [{
        lineId: 1,
        accountType: 0,
        accountId: "account-1"
      }]
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.equal(request.url, "https://eu-api.ymcs.yealink.com/v2/dm/devices/device-1/bindAccounts");
  assert.deepEqual(request.body, [{
    lineId: 1,
    accountType: 0,
    accountId: "account-1"
  }]);
  assert.equal(request.headers.Authorization, "Bearer token-789");
});

test("buildBindAccountsRequest preserves multiple account line bindings", () => {
  const request = buildBindAccountsRequest(
    {
      deviceId: "device-1",
      accounts: [{
        lineId: 1,
        accountType: 0,
        accountId: "account-1"
      }, {
        lineId: 2,
        accountType: 0,
        accountId: "account-2"
      }]
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123"
    }
  );

  assert.deepEqual(request.body, [{
    lineId: 1,
    accountType: 0,
    accountId: "account-1"
  }, {
    lineId: 2,
    accountType: 0,
    accountId: "account-2"
  }]);
});

test("buildBindAccountsRequest can still send wrapped account payloads", () => {
  const request = buildBindAccountsRequest(
    {
      deviceId: "device-1",
      accounts: [{
        lineId: 1,
        accountType: 0,
        accountId: "account-1"
      }]
    },
    sampleEnv,
    {
      accessToken: "token-789",
      timestamp: 1730000000000,
      nonce: "nonce-123",
      wrappedBody: true
    }
  );

  assert.deepEqual(request.body, {
    accounts: [{
      lineId: 1,
      accountType: 0,
      accountId: "account-1"
    }]
  });
});

test("extractYmcsMessage prefers structured message fields", () => {
  assert.equal(extractYmcsMessage({ message: "bad request" }), "bad request");
  assert.equal(extractYmcsMessage({ errors: [{ message: "first failure" }] }), "first failure");
  assert.equal(extractYmcsMessage({ errors: [{ field: "account-1", msg: "The resource does not exist or has been deleted" }] }), "The resource does not exist or has been deleted");
  assert.equal(extractYmcsMessage({ data: { failureList: [{ message: "This Mac used by other site." }] } }), "This Mac used by other site.");
  assert.equal(extractYmcsMessage({ id: "abc123" }), "Device created successfully.");
});
