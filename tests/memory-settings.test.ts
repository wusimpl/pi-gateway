import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemorySettingsStore, normalizeMemorySettings } from "../src/storage/memory-settings.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("memory settings", () => {
  it("模型配置写入后可由新 store 读取", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "pi-gateway-memory-settings-"));
    tempDirs.push(dataDir);

    await createMemorySettingsStore(dataDir).writeMemorySettings({
      model: { provider: "cpa", id: "gpt-memory" },
    });

    await expect(createMemorySettingsStore(dataDir).readMemorySettings()).resolves.toEqual({
      model: { provider: "cpa", id: "gpt-memory" },
    });
  });

  it("拒绝不完整配置", () => {
    expect(normalizeMemorySettings({ model: { provider: "cpa", id: "" } })).toBeNull();
    expect(normalizeMemorySettings(null)).toBeNull();
  });
});
