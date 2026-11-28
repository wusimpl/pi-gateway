import { AuthStorage, ModelRegistry } from "@mariozechner/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { findAvailableModel, listAvailableModels } from "./models.js";

const registry = {
  getAvailable: () => [
    ...ModelRegistry.create(AuthStorage.inMemory(), "/nonexistent/models.json")
      .getAll()
      .filter((model) => model.provider === "deepseek"),
    {
      provider: "deepseek",
      id: "deepseek-flash",
      name: "DeepSeek V4.1 Flash 1017",
    },
    { provider: "other", id: "deepseek-v4-pro" },
  ] as ReturnType<ModelRegistry["getAvailable"]>,
};

describe("available model exclusions", () => {
  it("filters built-in models before assigning contiguous selection numbers", async () => {
    const models = await listAvailableModels(registry);
    expect(models.map(({ label }) => label)).toEqual([
      "deepseek/deepseek-flash",
      "other/deepseek-v4-pro",
    ]);
    expect(models.map(({ order }) => order)).toEqual([1, 2]);
  });

  it("rejects excluded references and resolves retained models by reference or number", async () => {
    expect(await findAvailableModel("deepseek/deepseek-v4-flash", registry)).toBeNull();
    expect(await findAvailableModel("DEEPSEEK/DEEPSEEK-V4-PRO", registry)).toBeNull();
    expect(await findAvailableModel("3", registry)).toBeNull();
    expect((await findAvailableModel("1", registry))?.id).toBe("deepseek-flash");
    expect((await findAvailableModel("deepseek/deepseek-flash", registry))?.order).toBe(1);
  });
});
