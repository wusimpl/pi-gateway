import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelPreference } from "../types.js";

export interface MemorySettings {
  /** 跨会话记忆提取开关，默认开启 */
  enabled: boolean;
  model?: ModelPreference;
}

export interface MemorySettingsStore {
  readMemorySettings(): Promise<MemorySettings | null>;
  writeMemorySettings(settings: MemorySettings): Promise<void>;
}

export function createMemorySettingsStore(dataDir: string): MemorySettingsStore {
  const settingsDir = join(dataDir, "settings");
  const settingsPath = join(settingsDir, "memory.json");

  async function readMemorySettings(): Promise<MemorySettings | null> {
    try {
      const raw = await readFile(settingsPath, "utf-8");
      return normalizeMemorySettings(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async function writeMemorySettings(settings: MemorySettings): Promise<void> {
    const normalized = normalizeMemorySettings(settings);
    if (!normalized) {
      throw new Error("INVALID_MEMORY_SETTINGS");
    }

    await mkdir(settingsDir, { recursive: true });
    const temporaryPath = join(settingsDir, `.memory.json.${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf-8");
      await rename(temporaryPath, settingsPath);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  }

  return { readMemorySettings, writeMemorySettings };
}

export function normalizeMemorySettings(value: unknown): MemorySettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const model = (value as { model?: unknown }).model;
  let normalizedModel: ModelPreference | undefined;
  if (model && typeof model === "object" && !Array.isArray(model)) {
    const provider = typeof (model as { provider?: unknown }).provider === "string"
      ? (model as { provider: string }).provider.trim()
      : "";
    const id = typeof (model as { id?: unknown }).id === "string"
      ? (model as { id: string }).id.trim()
      : "";
    if (provider && id) {
      normalizedModel = { provider, id };
    }
  }

  return { enabled: enabledValue(value) ?? true, model: normalizedModel };
}

function enabledValue(value: unknown): boolean | undefined {
  const enabled = (value as { enabled?: unknown }).enabled;
  if (typeof enabled !== "boolean") {
    return undefined;
  }
  return enabled;
}
