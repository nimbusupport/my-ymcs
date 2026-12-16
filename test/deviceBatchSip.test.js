import test from "node:test";
import assert from "node:assert/strict";
import { addBatchWithSipBindings } from "../src/lib/deviceBatchSip.js";
import { getBatchFailureRows, isBatchSuccessful, mapBatchMessage } from "../src/lib/ymcsBatchResult.js";

const device = (index, accountId = "") => ({
  name: String(200 + index), mac: `c4fc2200000${index}`, sn: `SN-${index}`,
  modelInput: "W70B", siteId: "site-1",
  sipBindings: accountId ? [{ accountId, lineId: 1, accountType: 0 }] : []
});

test("batches without SIP selections keep the existing bulk flow", async () => {
  const body = { devices: [device(1)] };
  const expected = { ok: true, payload: {} };
  const result = await addBatchWithSipBindings(body, {}, {
    addSingle: () => assert.fail("Unexpected single-device request"),
    addBulk: async (input) => { assert.equal(input, body); return expected; }
  });
  assert.equal(result, expected);
});

test("mixed batches pass each device's exact SIP selection to the single-device binding flow", async () => {
  const devices = [device(1, "sip-1"), device(2), device(3, "sip-3")];
  const calls = [];
  const env = {};
  const result = await addBatchWithSipBindings({ devices }, env, {
    addSingle: async (input, actualEnv) => {
      assert.equal(actualEnv, env);
      calls.push(input);
      return { ok: true, deviceCreated: true };
    },
    addBulk: () => assert.fail("Bulk creation cannot return individual binding IDs")
  });
  assert.deepEqual(calls, devices);
  assert.deepEqual(result.createdRows, [0, 1, 2]);
  assert.equal(result.payload.boundCount, 2);
  assert.equal(isBatchSuccessful(result), true);
  assert.match(mapBatchMessage(result), /3 devices created, 2 SIP accounts bound/);
});

test("creation and binding failures stay distinct so created devices are not resubmitted", async () => {
  const results = [
    { ok: false, message: "Create rejected" },
    { ok: false, deviceCreated: true, message: "Device created. SIP account binding failed.", boundLineIds: [2] },
    { ok: true, deviceCreated: true }
  ];
  const partlyBound = device(2, "sip-2");
  partlyBound.sipBindings.push({ accountId: "sip-4", lineId: 2, accountType: 0 });
  const result = await addBatchWithSipBindings({ devices: [device(1, "sip-1"), partlyBound, device(3)] }, {}, {
    addSingle: async () => results.shift()
  });
  assert.equal(isBatchSuccessful(result), false);
  assert.deepEqual(result.createdRows, [1, 2]);
  assert.deepEqual(result.boundLines, [{ index: 1, lineIds: [2] }]);
  assert.equal(result.payload.createdCount, 2);
  assert.deepEqual(getBatchFailureRows(result).filter((index) => !result.createdRows.includes(index)), [0]);
  assert.match(mapBatchMessage(result), /2 devices created/);
  assert.match(mapBatchMessage(result), /SIP account binding failed/);
});

test("a failed request does not prevent subsequent devices from being processed", async () => {
  let calls = 0;
  const result = await addBatchWithSipBindings({ devices: [device(1, "sip-1"), device(2)] }, {}, {
    addSingle: async () => {
      if (calls++ === 0) throw new Error("Connection lost");
      return { ok: true, deviceCreated: true };
    }
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.createdRows, [1]);
  assert.equal(result.payload.errors[0].message, "Connection lost");
});

test("invalid later rows are rejected before creating any devices", async () => {
  await assert.rejects(addBatchWithSipBindings({ devices: [device(1, "sip-1"), { ...device(2), sn: "" }] }, {}, {
    addSingle: () => assert.fail("No device should be created before validation completes")
  }), /Serial Number/);
});
