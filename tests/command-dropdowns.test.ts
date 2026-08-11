import { describe, expect, it, vi } from "vitest";
import { createCommandService } from "../src/app/command-service.js";
import { createRuntimeConfigStore } from "../src/app/runtime-config.js";

function createDeps(selections: Array<{ selected?: string; selectedValues?: string[] }>) {
  let model = { provider: "cpa", id: "old" };
  const setModel = vi.fn((next) => { model = next; });
  const piSession = {
    get model() { return model; },
    setModel,
    thinkingLevel: "medium",
    setThinkingLevel: vi.fn(),
    getAllTools: () => [{ name: "read" }, { name: "firecrawl_search" }],
    getActiveToolNames: () => ["read"],
    setActiveToolsByName: vi.fn(),
  };
  const messenger = {
    sendRenderedMessage: vi.fn().mockResolvedValue(undefined),
    sendTextMessage: vi.fn().mockResolvedValue(undefined),
  };
  const selectCommandOption = vi.fn().mockImplementation(async () => ({
    status: "answered",
    ...selections.shift(),
  }));
  const userStateStore = {
    readUserState: vi.fn().mockResolvedValue({
      activeSessionId: "session_1",
      createdAt: "2026-08-11T00:00:00.000Z",
      updatedAt: "2026-08-11T00:00:00.000Z",
      lastActiveAt: "2026-08-11T00:00:00.000Z",
    }),
    writeUserState: vi.fn().mockResolvedValue(undefined),
  };
  const availableModel = {
    order: 1,
    provider: "cpa",
    id: "new",
    label: "cpa/new",
    model: { provider: "cpa", id: "new" },
  } as any;
  const service = createCommandService({
    config: {
      TEXT_CHUNK_LIMIT: 2000,
      CRON_DEFAULT_TZ: "Asia/Shanghai",
      FEISHU_AUDIO_TRANSCRIBE_DOUBAO_API_KEY: "key",
      DATA_DIR: "/tmp/pi-gateway-data",
    },
    messenger,
    sessionService: {
      getOrCreateActiveSession: vi.fn().mockResolvedValue({ activeSessionId: "session_1", piSession }),
      createNewSession: vi.fn(),
      listSessions: vi.fn(),
      resumeSession: vi.fn(),
    },
    userStateStore,
    workspaceService: { getUserWorkspaceDir: vi.fn() },
    runtimeState: {
      isLocked: vi.fn().mockReturnValue(false),
      hasActiveLocks: vi.fn(),
      beginRestartDrain: vi.fn(),
      cancelRestartDrain: vi.fn(),
      requestStop: vi.fn(),
    },
    restartService: { restartGateway: vi.fn() },
    listAvailableModels: vi.fn().mockResolvedValue([availableModel]),
    findAvailableModel: vi.fn().mockResolvedValue(availableModel),
    runtimeConfig: createRuntimeConfigStore({ STREAMING_ENABLED: true }),
    selectCommandOption,
  });
  return { service, selectCommandOption, setModel, userStateStore, piSession };
}

describe("command dropdowns", () => {
  it("/settings think 打开推理强度下拉，并沿用原设置流程", async () => {
    const deps = createDeps([{ selected: "think high" }]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "settings", args: "think" },
    );

    expect(deps.selectCommandOption).toHaveBeenCalledWith(expect.objectContaining({
      commandName: "settings",
      title: "推理强度",
      options: expect.arrayContaining([
        { label: "off", value: "think off" },
        { label: "high", value: "think high" },
        { label: "max", value: "think max" },
      ]),
    }));
    expect(deps.piSession.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(deps.userStateStore.writeUserState).toHaveBeenCalledWith(
      "ou_1",
      expect.objectContaining({ thinkingLevel: "high" }),
    );
  });

  it("/model 依次选择槽位和模型，并沿用原命令执行逻辑", async () => {
    const deps = createDeps([{ selected: "heavy" }, { selected: "cpa/new" }]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "model", args: "" },
    );

    expect(deps.selectCommandOption).toHaveBeenCalledTimes(2);
    expect(deps.setModel).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }));
    expect(deps.userStateStore.writeUserState).toHaveBeenCalledWith(
      "ou_1",
      expect.objectContaining({
        modelRouting: expect.objectContaining({ heavyModel: { provider: "cpa", id: "new" } }),
      }),
    );
  });

  it("/tools 通过操作下拉和多选下拉修改工具", async () => {
    const deps = createDeps([{ selected: "on" }, { selectedValues: ["firecrawl_search"] }]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "tools", args: "" },
    );

    expect(deps.selectCommandOption).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ multiple: true, commandName: "tools" }),
    );
    expect(deps.piSession.setActiveToolsByName).toHaveBeenCalledWith(["read", "firecrawl_search"]);
  });

  it("群聊普通成员不能打开具有写权限的设置下拉", async () => {
    const deps = createDeps([{ selected: "on" }]);
    const target = {
      kind: "group" as const,
      key: "oc_1",
      receiveIdType: "chat_id" as const,
      receiveId: "oc_1",
      chatId: "oc_1",
    };

    await deps.service.handleBridgeCommand(
      { openId: "ou_member" },
      { name: "route", args: "" },
      target,
    );

    expect(deps.selectCommandOption).not.toHaveBeenCalled();
  });
});
