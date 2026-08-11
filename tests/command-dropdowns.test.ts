import { describe, expect, it, vi } from "vitest";
import { SUPER_ADMIN_OPEN_ID } from "../src/app/access-control.js";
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
  return { service, selectCommandOption, setModel, userStateStore, piSession, messenger };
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

  it("/model edit 依次选择槽位和模型，并沿用原命令执行逻辑", async () => {
    const deps = createDeps([{ selected: "heavy" }, { selected: "cpa/new" }]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "model", args: "edit" },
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

  it("/tools edit 通过操作下拉和多选下拉修改工具", async () => {
    const deps = createDeps([{ selected: "on" }, { selectedValues: ["firecrawl_search"] }]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "tools", args: "edit" },
    );

    expect(deps.selectCommandOption).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ multiple: true, commandName: "tools" }),
    );
    expect(deps.piSession.setActiveToolsByName).toHaveBeenCalledWith(["read", "firecrawl_search"]);
  });

  it("群聊普通成员查看设置时不会进入修改流程", async () => {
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
    expect(deps.messenger.sendRenderedMessage).toHaveBeenCalledWith(
      "ou_member",
      expect.any(String),
      2000,
    );
    expect(deps.messenger.sendTextMessage).not.toHaveBeenCalled();
  });

  it("有选择卡片能力时，无参数 /tools 仍只返回工具列表", async () => {
    const deps = createDeps([]);

    await deps.service.handleBridgeCommand(
      { openId: "ou_1" },
      { name: "tools", args: "" },
    );

    expect(deps.selectCommandOption).not.toHaveBeenCalled();
    expect(deps.piSession.setActiveToolsByName).not.toHaveBeenCalled();
    expect(deps.messenger.sendRenderedMessage).toHaveBeenCalledWith(
      "ou_1",
      expect.any(String),
      2000,
    );
  });

  it.each([
    ["route", "ou_1"],
    ["settings", "ou_1"],
    ["toolcalls", "ou_1"],
    ["skill-folder", "ou_1"],
    ["stt", SUPER_ADMIN_OPEN_ID],
    ["stream", SUPER_ADMIN_OPEN_ID],
    ["reaction", SUPER_ADMIN_OPEN_ID],
    ["p2p", SUPER_ADMIN_OPEN_ID],
  ] as const)("有选择卡片能力时，无参数 /%s 只查看当前状态", async (name, openId) => {
    const deps = createDeps([]);

    await deps.service.handleBridgeCommand(
      { openId },
      { name, args: "" },
    );

    expect(deps.selectCommandOption).not.toHaveBeenCalled();
    expect(deps.userStateStore.writeUserState).not.toHaveBeenCalled();
  });

  it("有选择卡片能力时，无参数 /group 只查看当前设置", async () => {
    const deps = createDeps([]);
    const target = {
      kind: "group" as const,
      key: "oc_1",
      receiveIdType: "chat_id" as const,
      receiveId: "oc_1",
      chatId: "oc_1",
    };

    await deps.service.handleBridgeCommand(
      { openId: "ou_owner" },
      { name: "group", args: "" },
      target,
    );

    expect(deps.selectCommandOption).not.toHaveBeenCalled();
  });
});
