import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSiteConfig } from "../../public/yealink-cfg.js";
import {
  addSiteConfiguration,
  findSiteConfiguration,
  getSiteDetails,
  listOnlineSitePhones,
  pushSiteConfiguration,
  updateSiteDescription,
  validateDeviceInput
} from "./ymcsClient.js";
import { phoneModels } from "../config/deviceModels.js";

const POLL_INTERVAL_MS = 30_000;
const FOLLOW_UP_DELAY_MS = 3 * 60_000;
export const MANAGED_SITE_DESCRIPTION = "Automatic phone configuration managed by NimbusIP.";

function isManagedSite(description) {
  return String(description ?? "").split(/\r?\n/).includes(MANAGED_SITE_DESCRIPTION);
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function accountKey(env) {
  return hash([env.YMCS_BASE_URL, env.YMCS_REGION, env.YMCS_ACCESS_KEY_ID]);
}

export function createSiteProvisioning({ directory, environments, now = Date.now }) {
  const envByAccount = new Map(environments.map((env) => [accountKey(env), env]));
  const activeJobs = new Set();
  const modelRegistrations = new Map();

  function siteFile(account, siteId) {
    return path.join(directory, `${hash([account, siteId])}.json`);
  }

  async function readJob(file) {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }

  async function saveJob(file, job) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(job), { mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function ensureConfiguration(file, job, env) {
    if (job.configId) {
      return;
    }
    const name = job.configName ?? `NimbusIP Phone Defaults ${hash(job.siteId).slice(0, 16)}`;
    // A previous request may have reached YMCS before its response was lost.
    const existing = job.modelId || job.createAttempted
      ? await findSiteConfiguration(job.siteId, job.modelId, name, env)
      : null;
    if (!job.createAttempted) {
      job.createAttempted = true;
      await saveJob(file, job);
    }
    job.configId = existing?.id || await addSiteConfiguration({
      siteId: job.siteId,
      modelId: job.modelId,
      name,
      content: buildSiteConfig()
    }, env);
    if (job.oneTimePush) {
      job.oneTimePush.runAt = now() + FOLLOW_UP_DELAY_MS;
    }
    await saveJob(file, job);
    return !existing?.id;
  }

  async function registerSite({ siteId, name }, env, { reused = false } = {}) {
    const account = accountKey(env);
    const file = siteFile(account, siteId);
    try {
      if (reused) {
        const remote = await getSiteDetails(siteId, env);
        const description = String(remote?.Description ?? remote?.description ?? "");
        if (!isManagedSite(description)) {
          await updateSiteDescription(siteId, [description, MANAGED_SITE_DESCRIPTION].filter(Boolean).join("\n"), env);
        }
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      if (!(await readJob(file))?.modelBased) {
        await saveJob(file, { account, siteId, siteName: name, modelBased: true });
      }
      return "A site configuration will be created for each model when devices are added.";
    } catch {
      console.warn("Unable to save the YMCS site configuration job for", siteId);
      return "Automatic configuration could not be scheduled for this site.";
    }
  }

  async function registerModel(siteId, modelId, env, allowExistingSite) {
    const account = accountKey(env);
    const marker = siteFile(account, siteId);
    const file = path.join(directory, `${hash([account, siteId, modelId])}.json`);
    const registration = (modelRegistrations.get(marker) || Promise.resolve()).then(async () => {
      let site = await readJob(marker);
      let registrationFile = marker;
      if (!site?.modelBased) {
        const remote = await getSiteDetails(siteId, env);
        const managed = isManagedSite(remote?.Description ?? remote?.description);
        if (!managed && !allowExistingSite) return "";
        if (!remote?.name) throw new Error("YMCS did not return the selected site name.");
        if (!managed) {
          registrationFile = marker.replace(/\.json$/, ".selected.json");
        }
        const savedSite = managed ? site : await readJob(registrationFile);
        site = savedSite?.modelBased
          ? savedSite
          : { account, siteId, siteName: remote.name, modelBased: true };
        await mkdir(directory, { recursive: true, mode: 0o700 });
      }
      const existingJob = await readJob(file);
      if (existingJob) {
        if (!allowExistingSite) return "";
        return existingJob.configId
          ? `Site configuration "${existingJob.configName}" already exists in YMCS.`
          : `Site configuration "${existingJob.configName}" is pending. The app will retry automatically.`;
      }
      if (!site.primaryModelId) {
        site.primaryModelId = modelId;
        await saveJob(registrationFile, site);
      }
      const modelLabel = phoneModels.find((model) => model.modelId === modelId)?.shortType || modelId;
      const suffix = modelId === site.primaryModelId ? "" : ` - ${modelLabel}`.slice(0, 40);
      const configName = `NimbusIP Phone Defaults ${site.siteName}`
        .slice(0, 64 - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd() + suffix;
      const job = {
        account,
        siteId,
        modelId,
        configName,
        pushedDeviceIds: [],
        oneTimePush: { name: `One Time Push ${site.siteName} (${modelLabel})` }
      };
      activeJobs.add(file);
      try {
        await saveJob(file, job);
        try {
          const wasCreated = await ensureConfiguration(file, job, env);
          return wasCreated
            ? `Site configuration "${configName}" was created in YMCS. The app will request a push when a matching phone is online.`
            : "The model-specific site configuration already exists in YMCS.";
        } catch {
          console.warn("YMCS site configuration creation will be retried:", path.basename(file));
          return `Site configuration "${configName}" is pending. The app will retry automatically.`;
        }
      } finally {
        activeJobs.delete(file);
      }
    });
    const queued = registration.catch(() => {});
    modelRegistrations.set(marker, queued);
    try {
      return await registration;
    } catch {
      console.warn("Unable to schedule the YMCS configuration for", siteId, modelId);
      return "Automatic configuration could not be scheduled for a selected model.";
    } finally {
      if (modelRegistrations.get(marker) === queued) modelRegistrations.delete(marker);
    }
  }

  async function configureAddedDevices(devices, env, { allowExistingSite = false } = {}) {
    const seen = new Set();
    const messages = new Set();
    for (const device of devices) {
      const { siteId, modelId } = validateDeviceInput(device);
      const key = JSON.stringify([siteId, modelId]);
      if (siteId && !seen.has(key)) {
        seen.add(key);
        messages.add(await registerModel(siteId, modelId, env, allowExistingSite));
      }
    }
    return [...messages].filter(Boolean).join(" ");
  }

  async function provisionOnlinePhones(file) {
    if (activeJobs.has(file)) {
      return;
    }
    activeJobs.add(file);
    try {
      const job = await readJob(file);
      if (!job || job.modelBased) return;
      const env = envByAccount.get(job.account);
      if (!env) {
        throw new Error("The original YMCS account is unavailable.");
      }
      await ensureConfiguration(file, job, env);
      const phones = await listOnlineSitePhones(job.siteId, job.modelId, env);
      const pushed = new Set(job.pushedDeviceIds);
      const hasNewOnlinePhone = phones.some((phone) => !pushed.has(phone.id));
      const followUp = job.oneTimePush;
      const followUpDue = followUp && !followUp.submittedAt
        && job.lastPushSubmittedAt != null
        && now() >= Math.max(followUp.runAt, job.lastPushSubmittedAt + POLL_INTERVAL_MS)
        && phones.length > 0;
      if (hasNewOnlinePhone || followUpDue) {
        await pushSiteConfiguration(job.configId, env);
        job.lastPushSubmittedAt = now();
        if (followUpDue) {
          followUp.submittedAt = job.lastPushSubmittedAt;
        }
        job.pushedDeviceIds = [...new Set([...pushed, ...phones.map((phone) => phone.id)])];
        await saveJob(file, job);
        console.info("YMCS site push submitted:", followUpDue ? followUp.name : job.configName || job.siteId);
      }
    } catch {
      console.warn("YMCS site configuration job will be retried:", path.basename(file));
    } finally {
      activeJobs.delete(file);
    }
  }

  async function poll() {
    try {
      const names = await readdir(directory);
      for (const name of names.filter((entry) => /^[a-f0-9]{64}\.json$/.test(entry))) {
        await provisionOnlinePhones(path.join(directory, name));
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.warn("Unable to read the YMCS site configuration jobs.");
      }
    }
  }

  function start() {
    async function run() {
      await poll();
      setTimeout(run, POLL_INTERVAL_MS).unref();
    }
    void run();
  }

  return { registerSite, configureAddedDevices, poll, start };
}
