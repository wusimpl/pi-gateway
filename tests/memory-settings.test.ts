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
      enabled: true,
      model: { provider: "cpa", id: "gpt-memory" },
    });

    await expect(createMemorySettingsStore(dataDir).readMemorySettings()).resolves.toEqual({
      enabled: true,
      model: { provider: "cpa", id: "gpt-memory" },
    });
  });

  it("全局开关关闭后仍保留模型配置", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "pi-gateway-memory-settings-"));
    tempDirs.push(dataDir);

    const store = createMemorySettingsStore(dataDir);
    await store.writeMemorySettings({
      enabled: true,
      model: { provider: "cpa", id: "gpt-memory" },
    });
    await store.writeMemorySettings({
      enabled: false,
      model: { provider: "cpa", id: "gpt-memory" },
    });

    await expect(store.readMemorySettings()).resolves.toEqual({
      enabled: false,
      model: { provider: "cpa", id: "gpt-memory" },
    });
  });

  it("只写开关时允许缺少模型配置", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "pi-gateway-memory-settings-"));
    tempDirs.push(dataDir);

    await createMemorySettingsStore(dataDir).writeMemorySettings({ enabled: false });

    await expect(createMemorySettingsStore(dataDir).readMemorySettings()).resolves.toEqual({
      enabled: false,
      model: undefined,
    });
  });

  it("历史配置缺少 enabled 字段时默认开启", () => {
    expect(normalizeMemorySettings({ model: { provider: "cpa", id: "gpt-memory" } })).toEqual({
      enabled: true,
      model: { provider: "cpa", id: "gpt-memory" },
    });
    expect(normalizeMemorySettings({})).toEqual({ enabled: true, model: undefined });
  });

  it("拒绝不完整配置", () => {
    expect(normalizeMemorySettings(null)).toBeNull();
    expect(normalizeMemorySettings("x")).toBeNull();
    expect(normalizeMemorySettings([])).toBeNull();
  });
});
