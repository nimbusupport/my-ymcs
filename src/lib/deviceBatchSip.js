import { validateDeviceInput } from "./ymcsClient.js";

// Use the single-device flow when binding is requested so each account is bound
// using the ID returned for its own device, including the existing bind retries.
export async function addBatchWithSipBindings(body, env, { addSingle, addBulk }) {
  const devices = Array.isArray(body?.devices) ? body.devices : [];
  if (!devices.some((device) => device.sipBindings?.length || device.sipBinding)) {
    return addBulk(body, env);
  }
  if (!devices.length || devices.length > 100) {
    throw new Error("Provide between 1 and 100 devices.");
  }
  // Validate the whole batch before creating any devices.
  devices.forEach(validateDeviceInput);
  const errors = [];
  const createdRows = [];
  const boundLines = [];
  let successCount = 0;
  let boundCount = 0;
  for (const [index, device] of devices.entries()) {
    let result;
    try {
      result = await addSingle(device, env);
    } catch (error) {
      result = { ok: false, message: error instanceof Error ? error.message : "Device request failed." };
    }
    if (result.deviceCreated || result.ok) createdRows.push(index);
    if (result.boundLineIds?.length) boundLines.push({ index, lineIds: result.boundLineIds });
    if (result.ok) {
      successCount += 1;
      boundCount += (device.sipBindings || (device.sipBinding ? [device.sipBinding] : [])).length;
    } else {
      errors.push({ index, mac: device.mac, sn: device.sn, message: result.message || "Device request failed.", deviceCreated: Boolean(result.deviceCreated) });
    }
  }
  return {
    ok: true,
    status: 200,
    payload: { total: devices.length, successCount, failureCount: errors.length, errors, createdCount: createdRows.length, boundCount },
    createdRows,
    boundLines,
    requestBody: devices
  };
}
