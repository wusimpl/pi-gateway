import { loadConfig } from "./config.js";
import { setLogLevel, logger } from "./app/logger.js";
import { createCommandService } from "./app/command-service.js";
import { createPromptService } from "./app/prompt-service.js";
import { createRestartService, notifyRestartReadyIfNeeded, signalRestartReadyIfNeeded } from "./app/restart.js";
import { createMessageRouter } from "./app/router.js";
import { createRuntimeStateStore, type RuntimeStateStore } from "./app/state.js";
import { createCronRunner } from "./cron/runner.js";
import { createDeferredCronRunService } from "./cron/deferred-run.js";
import { createCronService, type CronService } from "./cron/service.js";
import { createCronStore } from "./cron/store.js";
import { ensureDir } from "./storage/files.js";
import { createFeishuConnection } from "./feishu/client.js";
import { resolveFeishuBotOpenId } from "./feishu/bot-info.js";
import {
  createFeishuChatInfoService,
  type FeishuChatInfoClient,
} from "./feishu/chat-info.js";
import {
  createFeishuSenderNameResolver,
  type FeishuUserClient,
} from "./feishu/user-context.js";
import {
  createFeishuDocsService,
  type FeishuDocsClient,
} from "./feishu/doc-service.js";
import { createFeishuMessageReader, type FeishuMessageClient } from "./feishu/inbound/message.js";
import { createFeishuResourceDownloader, type FeishuResourceClient } from "./feishu/inbound/resource.js";
import { createFeishuMessenger, type FeishuApiClient } from "./feishu/send.js";
import { createFeishuChoiceInteractionStore } from "./feishu/choice-interactions.js";
import { buildFeishuChoiceActionToast, parseFeishuChoiceCardAction } from "./feishu/choice-card.js";
import {
  buildFeishuModelSwitchCardResponse,
  parseFeishuModelSwitchCardAction,
} from "./feishu/model-switch-card.js";
import { parseFeishuBotMenuEvent, resolveFeishuBotMenuAction } from "./feishu/bot-menu.js";
import { createFeishuMemoryModelSelector } from "./feishu/model-selector.js";
import { createFeishuCommandSelector } from "./feishu/command-selector.js";
import { createP2PConversationTarget, getConversationTargetKey } from "./conversation.js";
import { isSuperAdminOpenId } from "./app/access-control.js";
import { canRunBridgeCommand } from "./app/command-permissions.js";
import { createAskUserChoiceExtension } from "./pi/extensions/ask-user-choice.js";
import { createFeishuDocsExtension } from "./pi/extensions/feishu-docs.js";
import { createFeishuFilesExtension } from "./pi/extensions/feishu-files.js";
import { createFeishuMessageExtension } from "./pi/extensions/feishu-message.js";
import { createSessionSearchExtension } from "./pi/extensions/session-search.js";
import { createCronTaskExtension } from "./pi/extensions/cron-task.js";
import { createSkillStatsExtension } from "./pi/extensions/skill-stats.js";
import { createAliyunTtsExtension } from "./pi/extensions/aliyun-tts.js";
import { createGrokSearchExtension } from "./pi/extensions/grok-search.js";
import { createWebSearchExtension } from "./pi/extensions/web-search.js";
import { createFirecrawlExtension } from "./pi/extensions/firecrawl.js";
import { createMemoryService } from "./pi/memory.js";
import { createMemoryChangesConfirmer } from "./feishu/memory-confirmation.js";
import { createModelRouter } from "./pi/model-routing.js";
import { findAvailableModel, listAvailableModels } from "./pi/models.js";
import { createPiRuntime, type PiRuntime } from "./pi/runtime.js";
import { createSessionSearchService } from "./pi/session-search.js";
import { createSessionService, type SessionService } from "./pi/sessions.js";
import { createSkillStatsStore } from "./pi/skill-stats.js";
import { createPromptRunner } from "./pi/stream.js";
import { setQuotedMessageDataDir } from "./storage/quoted-messages.js";
import { createConversationStateStore } from "./storage/conversations.js";
import { createGroupSettingsStore } from "./storage/group-settings.js";
import { createGroupUnmatchedMessageStore } from "./storage/group-unmatched-messages.js";
import { createMemorySettingsStore } from "./storage/memory-settings.js";
import { createP2PSettingsStore } from "./storage/p2p-settings.js";
import { createUserStateStore } from "./storage/users.js";
import { createWorkspaceService } from "./pi/workspace.js";
import { createRuntimeConfigStore } from "./app/runtime-config.js";
import { createAdminSettingsStore } from "./storage/admin-settings.js";
import { createAdminServer, type AdminServer } from "./admin/server.js";
import { createAdminTargetService } from "./admin/targets.js";
import { createAdminCommandExecutor, type AdminCaptureMessenger } from "./admin/command-executor.js";
import { createAdminPageDataService } from "./admin/page-data.js";

async function main() {
  const config = loadConfig();
  setLogLevel(config.LOG_LEVEL);

  logger.info("配置加载成功", {
    feishuDomain: config.FEISHU_DOMAIN,
    dataDir: config.DATA_DIR,
    workspaceRoot: config.PI_WORKSPACE_ROOT,
    disableGlobalAgents: config.PI_DISABLE_GLOBAL_AGENTS,
    gatewayAgentsFile: config.PI_GATEWAY_AGENTS_FILE,
    logLevel: config.LOG_LEVEL,
    processingReactionEnabled: Boolean(config.FEISHU_PROCESSING_REACTION_TYPE),
    steeringReactionEnabled: Boolean(config.FEISHU_STEERING_REACTION_TYPE),
    cronEnabled: config.CRON_ENABLED,
    cronDefaultTz: config.CRON_DEFAULT_TZ,
    grokSearchEnabled: config.GROK_SEARCH_ENABLED,
    webSearchEnabled: config.WEB_SEARCH_ENABLED,
    firecrawlEnabled: config.FIRECRAWL_ENABLED,
    firecrawlAllowKeyless: config.FIRECRAWL_ALLOW_KEYLESS,
    aliyunTtsEnabled: config.ALIYUN_TTS_ENABLED,
  });

  await ensureDir(config.DATA_DIR);
  logger.info("数据目录就绪", { dataDir: config.DATA_DIR });
  setQuotedMessageDataDir(config.DATA_DIR);

  await ensureDir(config.PI_WORKSPACE_ROOT);
  logger.info("Workspace 根目录就绪", { workspaceRoot: config.PI_WORKSPACE_ROOT });

  const runtimeState = createRuntimeStateStore();
  const userStateStore = createUserStateStore(config.DATA_DIR);
  const conversationStateStore = createConversationStateStore(config.DATA_DIR);
  const groupSettingsStore = createGroupSettingsStore(config.DATA_DIR);
  const groupUnmatchedMessageStore = createGroupUnmatchedMessageStore(config.DATA_DIR);
  const p2pSettingsStore = createP2PSettingsStore(config.DATA_DIR);
  const memorySettingsStore = createMemorySettingsStore(config.DATA_DIR);
  const workspaceService = createWorkspaceService(config.PI_WORKSPACE_ROOT);
  const skillStatsStore = createSkillStatsStore(config.DATA_DIR);

  let feishuConnection: ReturnType<typeof createFeishuConnection>;
  try {
    feishuConnection = createFeishuConnection(config);
    logger.info("飞书客户端就绪");
  } catch (err) {
    logger.error("飞书客户端初始化失败，请检查凭证配置", { error: String(err) });
    process.exit(1);
  }

  if (!config.FEISHU_BOT_OPEN_ID) {
    config.FEISHU_BOT_OPEN_ID = await resolveFeishuBotOpenId(feishuConnection.client);
  }
  const runtimeConfig = createRuntimeConfigStore(config);

  const feishuDocsService = createFeishuDocsService(
    feishuConnection.client as unknown as FeishuDocsClient,
    { feishuDomain: config.FEISHU_DOMAIN },
  );
  const feishuMessenger = createFeishuMessenger(
    feishuConnection.client as unknown as FeishuApiClient,
    { feishuDomain: config.FEISHU_DOMAIN },
  );
  const resolveFeishuSenderName = createFeishuSenderNameResolver(
    feishuConnection.client as unknown as FeishuUserClient,
  );
  const feishuChatInfoService = createFeishuChatInfoService(
    feishuConnection.client as unknown as FeishuChatInfoClient,
  );
  const choiceInteractionStore = createFeishuChoiceInteractionStore();
  const memoryModelSelector = createFeishuMemoryModelSelector(feishuMessenger, choiceInteractionStore);
  const commandSelector = createFeishuCommandSelector(feishuMessenger, choiceInteractionStore);
  const confirmMemoryChanges = createMemoryChangesConfirmer(feishuMessenger, choiceInteractionStore);

  let cronService: CronService | null = null;
  const deferredCronRunService = createDeferredCronRunService({
    getCronService: () => cronService,
    runtimeState,
    messenger: feishuMessenger,
  });
  const sessionSearchService = createSessionSearchService();
  let piRuntime: PiRuntime;
  try {
    piRuntime = createPiRuntime({
      disableGlobalAgents: config.PI_DISABLE_GLOBAL_AGENTS,
      gatewayAgentsFile: config.PI_GATEWAY_AGENTS_FILE,
      extensionFactories: [
        createAskUserChoiceExtension(feishuMessenger, choiceInteractionStore),
        createFeishuDocsExtension(feishuDocsService),
        createFeishuFilesExtension(feishuMessenger),
        createFeishuMessageExtension(feishuMessenger),
        createSessionSearchExtension({
          searchService: sessionSearchService,
          resolveSessionsDir: (identity, conversationTarget) =>
            conversationTarget && conversationTarget.kind !== "p2p"
              ? conversationStateStore.conversationSessionsDir(
                  getConversationTargetKey(conversationTarget, identity.openId),
                )
              : userStateStore.userSessionsDir(identity.openId),
        }),
        ...(config.WEB_SEARCH_ENABLED
          ? [
              createWebSearchExtension({
                apiKey: config.TAVILY_API_KEY,
              }),
            ]
          : []),
        ...(config.GROK_SEARCH_ENABLED
          ? [
              createGrokSearchExtension({
                apiKey: config.GROK_SEARCH_API_KEY,
                baseUrl: config.GROK_SEARCH_BASE_URL,
                model: config.GROK_SEARCH_MODEL,
              }),
            ]
          : []),
        ...(config.FIRECRAWL_ENABLED
          ? [
              createFirecrawlExtension({
                apiKey: config.FIRECRAWL_API_KEY,
                baseUrl: config.FIRECRAWL_BASE_URL,
                allowKeyless: config.FIRECRAWL_ALLOW_KEYLESS,
              }),
            ]
          : []),
        ...(config.ALIYUN_TTS_ENABLED
          ? [
              createAliyunTtsExtension({
                apiKey: config.DASHSCOPE_API_KEY,
                baseUrl: config.ALIYUN_TTS_BASE_URL,
                model: config.ALIYUN_TTS_MODEL,
                voice: config.ALIYUN_TTS_VOICE,
                format: config.ALIYUN_TTS_FORMAT,
                sampleRate: config.ALIYUN_TTS_SAMPLE_RATE,
              }),
            ]
          : []),
        createSkillStatsExtension(skillStatsStore),
        ...(config.CRON_ENABLED
          ? [
              createCronTaskExtension(() => cronService, undefined, () => deferredCronRunService),
            ]
          : []),
      ],
    });
    logger.info("Pi 运行时就绪");
  } catch (err) {
    logger.error("Pi 运行时初始化失败，服务无法启动", { error: String(err) });
    process.exit(1);
  }

  try {
    const models = await checkPiModels(piRuntime);
    if (models.length === 0) {
      logger.error("Pi 无可用模型，请检查 API Key 配置");
      process.exit(1);
    }
    logger.info(`Pi 自检通过: ${models.length} 个可用模型`);
  } catch (err) {
    logger.error("Pi 自检失败", { error: String(err) });
    process.exit(1);
  }

  const feishuMessageReader = createFeishuMessageReader(
    feishuConnection.client as unknown as FeishuMessageClient,
  );
  const feishuResourceDownloader = createFeishuResourceDownloader(
    feishuConnection.client as unknown as FeishuResourceClient,
  );
  const promptRunner = createPromptRunner(feishuMessenger);
  if (config.CRON_ENABLED) {
    const cronStore = createCronStore(config.DATA_DIR);
    const cronRunner = createCronRunner({
      config,
      runtime: piRuntime,
      runtimeState,
      workspaceService,
      promptRunner,
      messenger: feishuMessenger,
      deferredCronRunService,
    });
    cronService = createCronService({
      store: cronStore,
      runner: cronRunner,
      defaultTz: config.CRON_DEFAULT_TZ,
      enabled: config.CRON_ENABLED,
    });
    await cronService.start();
  }
  const memoryService = createMemoryService({
    registry: piRuntime.getModelRegistry(),
  });
  const sessionService = createSessionService({
    runtime: piRuntime,
    userStateStore,
    conversationStateStore,
    workspaceService,
  });
  const restartService = createRestartService();
  const adminSettingsStore = createAdminSettingsStore(config.DATA_DIR);
  const createCommandServiceWithMessenger = (
    messenger: AdminCaptureMessenger | typeof feishuMessenger,
    interactive = false,
  ) => createCommandService({
    config,
    messenger,
    sessionService,
    userStateStore,
    workspaceService,
    runtimeState,
    restartService,
    listAvailableModels: () => listAvailableModels(piRuntime.getModelRegistry()),
    findAvailableModel: (rawRef: string) => findAvailableModel(rawRef, piRuntime.getModelRegistry()),
    cronService: cronService ?? undefined,
    deferredCronRunService,
    groupOwnerResolver: feishuChatInfoService,
    runtimeConfig,
    skillStatsStore,
    groupSettingsStore,
    groupUnmatchedMessageStore,
    p2pSettingsStore,
    adminSettingsStore,
    memoryService,
    memorySettingsStore,
    confirmMemoryChanges: interactive ? confirmMemoryChanges : undefined,
    selectMemoryModel: interactive ? (input) => memoryModelSelector.select(input) : undefined,
    selectCommandOption: interactive ? (input) => commandSelector.select(input) : undefined,
    sendInteractiveCard: interactive
      ? (identity, conversationTarget, content) =>
          conversationTarget && conversationTarget.kind !== "p2p"
            ? feishuMessenger.sendFeishuMessageToTarget(conversationTarget, "interactive", content)
            : feishuMessenger.sendFeishuMessage(identity.openId, "interactive", content)
      : undefined,
  });
  const commandService = createCommandServiceWithMessenger(feishuMessenger, true);
  const promptService = createPromptService({
    config,
    runtimeConfig,
    runtimeState,
    sessionService,
    userStateStore,
    workspaceService,
    promptRunner,
    messenger: {
      sendTextMessage: (...args) => feishuMessenger.sendTextMessage(...args),
      sendTextMessageToTarget: (...args) => feishuMessenger.sendTextMessageToTarget(...args),
      addProcessingReaction: (...args) => feishuMessenger.addProcessingReaction(...args),
    },
    downloadResource: feishuResourceDownloader,
    readQuotedMessage: feishuMessageReader,
    resolveSenderName: async (identity) => resolveFeishuSenderName(identity),
    modelRouter: createModelRouter({ registry: piRuntime.getModelRegistry() }),
    memoryService,
    deferredCronRunService,
  });
  const router = createMessageRouter({
    stateStore: runtimeState,
    commandService,
    promptService,
    config,
    groupSettingsStore,
    groupUnmatchedMessageStore,
    p2pSettingsStore,
    runtimeConfig,
    groupOwnerResolver: feishuChatInfoService,
    adminResolver: {
      isAdmin: async (openId: string) => {
        const ids = await adminSettingsStore.readAdminOpenIds();
        return ids.includes(openId);
      },
    },
  });
  logger.info("消息路由就绪");

  let adminServer: AdminServer | null = null;
  if (config.ADMIN_ENABLED) {
    const adminTargets = createAdminTargetService(config);
    const adminCommandExecutor = createAdminCommandExecutor({
      config,
      messenger: feishuMessenger,
      createCommandService: (messenger) => createCommandServiceWithMessenger(messenger),
    });
    const adminPages = createAdminPageDataService({
      targets: adminTargets,
      sessionService,
      runtimeState,
      listAvailableModels: () => listAvailableModels(piRuntime.getModelRegistry()),
      runtimeConfig,
      cronService: cronService ?? undefined,
      groupSettingsStore,
      skillStatsStore,
    });
    adminServer = createAdminServer(config, {
      targets: adminTargets,
      commands: adminCommandExecutor,
      pages: adminPages,
    });
    await adminServer.start();
  }

  registerShutdown(sessionService, runtimeState, cronService, adminServer);

  const isP2PMenuAllowed = async (openId: string): Promise<boolean> => {
    if (isSuperAdminOpenId(openId)) {
      return true;
    }
    const persisted = await p2pSettingsStore.readP2PRoutingConfig();
    const p2pConfig = persisted ?? runtimeConfig.getP2PRoutingConfig();
    if (p2pConfig.FEISHU_P2P_CHAT_POLICY === "all") {
      return true;
    }
    return p2pConfig.FEISHU_P2P_CHAT_ALLOWLIST.includes(openId);
  };

  const adminResolver = {
    isAdmin: async (openId: string) => {
      const ids = await adminSettingsStore.readAdminOpenIds();
      return ids.includes(openId);
    },
  };

  try {
    await feishuConnection.startMessageConnection(
      router.handleFeishuMessage,
      async (data) => {
        const modelSwitchAction = parseFeishuModelSwitchCardAction(data);
        if (modelSwitchAction) {
          try {
            return await commandService.handleModelSwitchCardAction(modelSwitchAction);
          } catch (err) {
            logger.error("飞书模型切换卡片回调处理失败", { error: String(err) });
            return buildFeishuModelSwitchCardResponse("error", "模型切换失败，请稍后重试。");
          }
        }

        const action = parseFeishuChoiceCardAction(data);
        if (!action) return undefined;
        try {
          return choiceInteractionStore.handleCardAction(action);
        } catch (err) {
          logger.error("飞书选择卡片回调处理失败", { error: String(err) });
          return buildFeishuChoiceActionToast("error", "选择处理失败，请稍后重试。");
        }
      },
      async (data) => {
        const menuEvent = parseFeishuBotMenuEvent(data);
        if (!menuEvent) {
          logger.debug("忽略无效的飞书机器人菜单事件");
          return;
        }

        const dedupeKey = menuEvent.eventId
          ? `bot_menu:${menuEvent.eventId}`
          : `bot_menu:${menuEvent.identity.openId}:${menuEvent.eventKey}:${menuEvent.timestamp ?? ""}`;
        if (runtimeState.isDuplicate(dedupeKey)) {
          logger.debug("重复机器人菜单事件已忽略", { dedupeKey });
          return;
        }

        const { identity, eventKey } = menuEvent;
        if (!await isP2PMenuAllowed(identity.openId)) {
          logger.warn("非允许用户点击机器人自定义菜单，已忽略", {
            openId: identity.openId,
            eventKey,
          });
          return;
        }

        const target = createP2PConversationTarget(identity.openId);
        if (!target) return;

        logger.info("收到机器人自定义菜单点击", {
          openId: identity.openId,
          eventKey,
        });

        const menuAction = resolveFeishuBotMenuAction(eventKey);
        if (menuAction.kind === "open_model_panel") {
          await commandService.openModelSwitchPanel(identity, target);
          return;
        }
        if (menuAction.kind === "switch_model") {
          await commandService.handleBridgeCommand(
            identity,
            { name: "model", args: menuAction.modelRef },
            target,
          );
          return;
        }
        if (menuAction.kind === "set_thinking") {
          await commandService.handleBridgeCommand(
            identity,
            { name: "settings", args: `think ${menuAction.level}` },
            target,
          );
          return;
        }
        if (menuAction.kind === "toggle_route") {
          const userState = await userStateStore.readUserState(identity.openId);
          const nextArg = userState?.modelRouting?.enabled ? "off" : "on";
          await commandService.handleBridgeCommand(
            identity,
            { name: "route", args: nextArg },
            target,
          );
          return;
        }
        if (menuAction.kind === "bridge_command") {
          if (!await canRunBridgeCommand(identity, menuAction.command, target, feishuChatInfoService, adminResolver)) {
            await commandService.handleUnauthorizedBridgeCommand(identity, menuAction.command, target);
            return;
          }
          await commandService.handleBridgeCommand(identity, menuAction.command, target);
          return;
        }

        // 未预设的 event_key：给出清晰提示并打开模型切换面板，方便调试
        await feishuMessenger.sendTextMessage(
          identity.openId,
          `收到自定义菜单事件「${menuAction.eventKey}」。如需配置常用菜单，可将事件 Key 设为 switch_model、model:<模型名>、think:<强度>、new、status、stop 或 route_toggle。`,
        );
        await commandService.openModelSwitchPanel(identity, target);
      },
    );
    await signalRestartReadyIfNeeded();
    await notifyRestartReadyIfNeeded(config.DATA_DIR, feishuMessenger);
    logger.info("🚀 pi-gateway 服务已启动，等待飞书消息...");
  } catch (err) {
    logger.error("飞书 WebSocket 连接失败", { error: String(err) });
    process.exit(1);
  }
}

/** 自检：获取可用模型数量 */
async function checkPiModels(runtime: PiRuntime): Promise<Array<{ provider: string; id: string }>> {
  return runtime.getModelRegistry().getAvailable();
}

function registerShutdown(
  sessionService: Pick<SessionService, "disposeAllSessions">,
  runtimeState: Pick<RuntimeStateStore, "clearAllState">,
  cronService?: Pick<CronService, "stop"> | null,
  adminServer?: Pick<AdminServer, "stop"> | null,
) {
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`收到 ${signal}，开始优雅关停...`);

    try {
      await adminServer?.stop?.();
      await cronService?.stop?.();
      sessionService.disposeAllSessions();
      runtimeState.clearAllState();
      logger.info("优雅关停完成");
    } catch (err) {
      logger.error("关停过程中出错", { error: String(err) });
    }

    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("启动失败:", err);
  process.exit(1);
});
