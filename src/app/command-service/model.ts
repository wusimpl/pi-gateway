import { createP2PConversationTarget, type ConversationTarget } from "../../conversation.js";
import {
  buildFeishuModelSwitchCardContent,
  buildFeishuModelSwitchCardResponse,
  type FeishuModelSwitchCardAction,
  type FeishuModelSwitchCardCallbackResponse,
} from "../../feishu/model-switch-card.js";
import {
  type AvailableModelInfo,
  filterAvailableModels,
  formatModelLabel,
  recordRecentModel,
} from "../../pi/models.js";
import {
  getModelRoutingConfig,
  hasCompleteModelRoutingConfig,
  setModelRouteSlot,
} from "../../pi/model-routing.js";
import type { MemorySettingsStore } from "../../storage/memory-settings.js";
import type { ModelRouteSlot, UserIdentity } from "../../types.js";
import { isSuperAdminOpenId } from "../access-control.js";
import { handleBridgeCommand, type BridgeCommand } from "../commands.js";
import {
  getCurrentModelLabel,
  getCurrentThinkingLevel,
  normalizeModelPreference,
} from "./helpers.js";
import {
  parseModelCommandArgs,
  parseModelProviderFilterArg,
  parseOnOffArgs,
} from "./parsers.js";
import type {
  CommandOptionSelector,
  CommandReplySender,
  MemoryModelSelectionResult,
  TargetStateAccess,
} from "./types.js";

interface ModelCommandHandlersDeps extends TargetStateAccess {
  listAvailableModels(): Promise<AvailableModelInfo[]>;
  findAvailableModel(rawRef: string): Promise<AvailableModelInfo | null>;
  isConversationLocked(identity: UserIdentity, conversationTarget?: ConversationTarget): boolean;
  memorySettingsStore?: Pick<MemorySettingsStore, "readMemorySettings" | "writeMemorySettings">;
  selectMemoryModel?: (input: {
    identity: UserIdentity;
    models: AvailableModelInfo[];
    currentModel?: { provider: string; id: string };
  }) => Promise<MemoryModelSelectionResult>;
  selectCommandOption?: CommandOptionSelector;
  sendInteractiveCard?: (
    identity: UserIdentity,
    conversationTarget: ConversationTarget | undefined,
    content: Record<string, unknown>,
  ) => Promise<string | null>;
  canWriteModel?: (
    identity: UserIdentity,
    conversationTarget: ConversationTarget,
  ) => Promise<boolean>;
  sendTextReply: CommandReplySender;
  sendCommandReply: CommandReplySender;
}

export function createModelCommandHandlers(deps: ModelCommandHandlersDeps) {
  async function openModelSwitchPanel(
    identity: UserIdentity,
    conversationTarget?: ConversationTarget,
    activeSlot: ModelRouteSlot = "heavy",
  ): Promise<void> {
    const resolvedTarget = conversationTarget ?? createP2PConversationTarget(identity.openId)!;
    const [sessionState, userState, availableModels] = await Promise.all([
      deps.getActiveSession(identity, conversationTarget),
      deps.readTargetState(identity, conversationTarget),
      deps.listAvailableModels(),
    ]);

    if (!deps.sendInteractiveCard) {
      const reply = handleBridgeCommand({ name: "model", args: "list" }, {
        openId: identity.openId,
        currentModel: getCurrentModelLabel(sessionState.piSession),
        availableModelCount: availableModels.length,
        availableModels,
        modelRouting: getModelRoutingConfig(userState),
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    if (availableModels.length === 0) {
      await deps.sendTextReply(identity, conversationTarget, "当前没有可用模型。");
      return;
    }

    const card = buildFeishuModelSwitchCardContent({
      conversationTarget: resolvedTarget,
      availableModels,
      currentModelLabel: getCurrentModelLabel(sessionState.piSession),
      thinkingLevel: userState?.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession),
      modelRouting: getModelRoutingConfig(userState),
      recentModels: userState?.recentModels,
      activeSlot,
    });
    const messageId = await deps.sendInteractiveCard(identity, conversationTarget, card);
    if (!messageId) {
      await deps.sendTextReply(identity, conversationTarget, "模型切换卡片发送失败，请使用 /model list 查看模型列表。");
    }
  }

  async function handleModelSwitchCardAction(
    action: FeishuModelSwitchCardAction,
  ): Promise<FeishuModelSwitchCardCallbackResponse> {
    const identity: UserIdentity = { openId: action.openId };
    const target = action.conversationTarget;

    if (deps.canWriteModel && !await deps.canWriteModel(identity, target)) {
      return buildFeishuModelSwitchCardResponse("warning", "只有群主或管理员可以修改群聊模型设置。");
    }

    if (action.actionType === "select_slot") {
      const nextSlot = action.nextSlot ?? "heavy";
      const [sessionState, userState, availableModels] = await Promise.all([
        deps.getActiveSession(identity, target),
        deps.readTargetState(identity, target),
        deps.listAvailableModels(),
      ]);
      const updatedCard = buildFeishuModelSwitchCardContent({
        conversationTarget: target,
        availableModels,
        currentModelLabel: getCurrentModelLabel(sessionState.piSession),
        thinkingLevel: userState?.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession),
        modelRouting: getModelRoutingConfig(userState),
        recentModels: userState?.recentModels,
        activeSlot: nextSlot,
      });
      return buildFeishuModelSwitchCardResponse(
        "info",
        `已切换到${formatSlotSelectionLabel(nextSlot)}模型配置`,
        updatedCard,
      );
    }

    if (action.actionType === "select_thinking") {
      if (!action.thinkingLevel) {
        return buildFeishuModelSwitchCardResponse("warning", "无效的推理强度选项。");
      }
      const sessionState = await deps.getActiveSession(identity, target);
      const userState = await deps.ensureTargetState(identity, target, sessionState);
      userState.thinkingLevel = action.thinkingLevel;
      userState.updatedAt = new Date().toISOString();
      sessionState.piSession.setThinkingLevel?.(action.thinkingLevel);
      await deps.writeTargetState(identity, target, userState);

      const availableModels = await deps.listAvailableModels();
      const updatedCard = buildFeishuModelSwitchCardContent({
        conversationTarget: target,
        availableModels,
        currentModelLabel: getCurrentModelLabel(sessionState.piSession),
        thinkingLevel: userState.thinkingLevel,
        modelRouting: getModelRoutingConfig(userState),
        recentModels: userState.recentModels,
        activeSlot: action.slot,
      });
      return buildFeishuModelSwitchCardResponse(
        "success",
        `推理强度已切换为 ${action.thinkingLevel}`,
        updatedCard,
      );
    }

    if (action.actionType === "toggle_route") {
      const sessionState = await deps.getActiveSession(identity, target);
      const userState = await deps.ensureTargetState(identity, target, sessionState);
      userState.modelRouting = getModelRoutingConfig(userState);
      const nextEnabled = !userState.modelRouting.enabled;
      if (nextEnabled && !hasCompleteModelRoutingConfig(userState)) {
        return buildFeishuModelSwitchCardResponse(
          "warning",
          "请先配置好 heavy / light / router 三个槽位后再开启自动路由。",
        );
      }
      userState.modelRouting.enabled = nextEnabled;
      userState.updatedAt = new Date().toISOString();
      await deps.writeTargetState(identity, target, userState);

      const availableModels = await deps.listAvailableModels();
      const updatedCard = buildFeishuModelSwitchCardContent({
        conversationTarget: target,
        availableModels,
        currentModelLabel: getCurrentModelLabel(sessionState.piSession),
        thinkingLevel: userState.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession),
        modelRouting: getModelRoutingConfig(userState),
        recentModels: userState.recentModels,
        activeSlot: action.slot,
      });
      return buildFeishuModelSwitchCardResponse(
        "success",
        `自动路由已${nextEnabled ? "开启" : "关闭"}`,
        updatedCard,
      );
    }

    // select_model
    if (deps.isConversationLocked(identity, target)) {
      return buildFeishuModelSwitchCardResponse("warning", "当前还有任务在跑，等这条回复结束后再切模型。");
    }

    const modelRef = action.modelRef?.trim();
    if (!modelRef) {
      return buildFeishuModelSwitchCardResponse("warning", "未指定要切换的模型。");
    }

    const targetModel = await deps.findAvailableModel(modelRef);
    if (!targetModel) {
      return buildFeishuModelSwitchCardResponse("warning", "这个模型当前不可用，请重新选择。");
    }

    const sessionState = await deps.getActiveSession(identity, target);
    const userState = await deps.ensureTargetState(identity, target, sessionState);
    const modelPreference = normalizeModelPreference(targetModel.model) ?? {
      provider: targetModel.provider,
      id: targetModel.id,
    };
    setModelRouteSlot(userState, action.slot, modelPreference);
    userState.recentModels = recordRecentModel(userState.recentModels, modelPreference);
    userState.updatedAt = new Date().toISOString();

    if (action.slot === "heavy") {
      await sessionState.piSession.setModel?.(targetModel.model);
      if (userState.thinkingLevel) {
        sessionState.piSession.setThinkingLevel?.(userState.thinkingLevel);
      }
    }

    await deps.writeTargetState(identity, target, userState);

    const availableModels = await deps.listAvailableModels();
    const updatedCard = buildFeishuModelSwitchCardContent({
      conversationTarget: target,
      availableModels,
      currentModelLabel: getCurrentModelLabel(sessionState.piSession) ?? formatModelLabel(targetModel.provider, targetModel.id),
      thinkingLevel: userState.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession),
      modelRouting: getModelRoutingConfig(userState),
      recentModels: userState.recentModels,
      activeSlot: action.slot,
    });
    return buildFeishuModelSwitchCardResponse(
      "success",
      `已切换${formatSlotSelectionLabel(action.slot)}模型：${targetModel.id}`,
      updatedCard,
    );
  }

  async function handleModelCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const argText = command.args.trim();
    const lowerArg = argText.toLowerCase();

    if (lowerArg === "memory" || lowerArg.startsWith("memory ")) {
      await handleMemoryModelCommand(identity, argText, conversationTarget);
      return;
    }

    if (!argText || lowerArg === "edit") {
      if (deps.sendInteractiveCard) {
        await openModelSwitchPanel(identity, conversationTarget, "heavy");
        return;
      }

      if (lowerArg === "edit") {
        if (!deps.selectCommandOption) {
          await deps.sendTextReply(identity, conversationTarget, "这里不能打开模型设置，请使用 /model router|light|heavy <模型> 直接修改。");
          return;
        }
        const sessionState = await deps.getActiveSession(identity, conversationTarget);
        const availableModels = await deps.listAvailableModels();
        if (availableModels.length === 0) {
          await deps.sendTextReply(identity, conversationTarget, "当前没有可用模型。");
          return;
        }
        const slotSelection = await deps.selectCommandOption({
          identity,
          conversationTarget,
          commandName: "model",
          permissionArgs: "heavy 1",
          title: "切换模型",
          question: `当前模型：${getCurrentModelLabel(sessionState.piSession) ?? "未知"}\n请选择要配置的模型槽位。`,
          placeholder: "选择模型槽位",
          options: [
            { label: "主模型（heavy）", value: "heavy" },
            { label: "轻量模型（light）", value: "light" },
            { label: "路由模型（router）", value: "router" },
          ],
        });
        if (slotSelection.status !== "answered" || !slotSelection.selected) return;
        const modelSelection = await deps.selectCommandOption({
          identity,
          conversationTarget,
          commandName: "model",
          permissionArgs: `${slotSelection.selected} 1`,
          title: `选择${formatSlotSelectionLabel(slotSelection.selected)}模型`,
          question: "请选择当前环境可用的模型。",
          placeholder: "选择模型",
          options: availableModels.map((model) => ({ label: model.label, value: `${model.provider}/${model.id}` })),
        });
        if (modelSelection.status !== "answered" || !modelSelection.selected) return;
        await handleModelCommand(identity, {
          name: "model",
          args: `${slotSelection.selected} ${modelSelection.selected}`,
        }, conversationTarget);
        return;
      }
    }

    if (!argText || lowerArg === "status" || lowerArg === "list") {
      const sessionState = await deps.getActiveSession(identity, conversationTarget);
      const userState = await deps.readTargetState(identity, conversationTarget);
      const availableModels = await deps.listAvailableModels();
      const reply = handleBridgeCommand(command, {
        openId,
        currentModel: getCurrentModelLabel(sessionState.piSession),
        availableModelCount: availableModels.length,
        availableModels,
        modelRouting: getModelRoutingConfig(userState),
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    const providerFilter = parseModelProviderFilterArg(argText);
    if (providerFilter) {
      const availableModels = await deps.listAvailableModels();
      const filteredModels = filterAvailableModels(availableModels, providerFilter);
      if (filteredModels.length > 0) {
        const sessionState = await deps.getActiveSession(identity, conversationTarget);
        const userState = await deps.readTargetState(identity, conversationTarget);
        const reply = handleBridgeCommand(command, {
          openId,
          currentModel: getCurrentModelLabel(sessionState.piSession),
          requestedProvider: providerFilter,
          availableModels: filteredModels,
          modelRouting: getModelRoutingConfig(userState),
        });
        await deps.sendCommandReply(identity, conversationTarget, reply);
        return;
      }

      // 单词参数不是已知 provider 时，按快捷模型名/关键词处理（先做写权限校验防止群聊越权）
      const resolvedTarget = conversationTarget ?? createP2PConversationTarget(openId)!;
      if (deps.canWriteModel && !await deps.canWriteModel(identity, resolvedTarget)) {
        await deps.sendTextReply(identity, conversationTarget, "这个命令只有 owner 或 super admin 可以在群里使用。用 /commands 查看当前可用命令。");
        return;
      }
    }

    if (deps.isConversationLocked(identity, conversationTarget)) {
      await deps.sendTextReply(identity, conversationTarget, "当前还有任务在跑，等这条回复结束后再切模型。");
      return;
    }

    const parsed = parseModelCommandArgs(argText);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    if (!parsed.modelRef || !parsed.slot) {
      await deps.sendTextReply(identity, conversationTarget, "用法：/model router|light|heavy <序号或provider/model>。");
      return;
    }

    const targetModel = await deps.findAvailableModel(parsed.modelRef);
    if (!targetModel) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        "没找到唯一匹配的可用模型。\n\n发 /model 打开切换面板，或用 /model list 查看编号后再切换。",
      );
      return;
    }

    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const previousModel = getCurrentModelLabel(sessionState.piSession);
    const userState = await deps.ensureTargetState(identity, conversationTarget, sessionState);
    const modelPreference = normalizeModelPreference(targetModel.model) ?? {
      provider: targetModel.provider,
      id: targetModel.id,
    };
    setModelRouteSlot(userState, parsed.slot, modelPreference);
    userState.recentModels = recordRecentModel(userState.recentModels, modelPreference);
    userState.updatedAt = new Date().toISOString();

    if (parsed.slot === "heavy") {
      await sessionState.piSession.setModel!(targetModel.model);
      if (userState.thinkingLevel) {
        sessionState.piSession.setThinkingLevel!(userState.thinkingLevel);
      }
    }

    await deps.writeTargetState(identity, conversationTarget, userState);

    const reply = handleBridgeCommand(command, {
      openId,
      currentModel: getCurrentModelLabel(sessionState.piSession) ?? formatModelLabel(targetModel.provider, targetModel.id),
      currentThinkingLevel: getCurrentThinkingLevel(sessionState.piSession),
      previousModel,
      modelRouting: getModelRoutingConfig(userState),
      modelRouteSlot: parsed.slot,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function handleMemoryModelCommand(
    identity: UserIdentity,
    argText: string,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (conversationTarget?.kind !== "p2p" || !isSuperAdminOpenId(identity.openId)) {
      await deps.sendTextReply(identity, conversationTarget, "这个命令只有 Super Admin 可以在机器人私聊中使用。");
      return;
    }
    if (!deps.memorySettingsStore) {
      throw new Error("MEMORY_SETTINGS_STORE_REQUIRED");
    }

    let modelRef = argText.slice("memory".length).trim();
    if (!modelRef) {
      const [settings, availableModels] = await Promise.all([
        deps.memorySettingsStore.readMemorySettings(),
        deps.listAvailableModels(),
      ]);
      if (availableModels.length === 0) {
        await deps.sendTextReply(identity, conversationTarget, "当前没有可用模型。");
        return;
      }
      if (!deps.selectMemoryModel) {
        throw new Error("MEMORY_MODEL_SELECTOR_REQUIRED");
      }
      const selection = await deps.selectMemoryModel({
        identity,
        models: availableModels,
        currentModel: settings?.model,
      });
      if (selection.status !== "answered") {
        return;
      }
      modelRef = selection.selected;
    }

    const targetModel = await deps.findAvailableModel(modelRef);
    if (!targetModel) {
      await deps.sendTextReply(identity, conversationTarget, "没找到这个模型，或者它现在还不能用。先执行 /model memory 查看可用编号。");
      return;
    }

    const currentSettings = await deps.memorySettingsStore.readMemorySettings();
    await deps.memorySettingsStore.writeMemorySettings({
      enabled: currentSettings?.enabled ?? true,
      model: { provider: targetModel.provider, id: targetModel.id },
    });
    await deps.sendCommandReply(
      identity,
      conversationTarget,
      `✅ 已设置记忆模型: ${formatModelLabel(targetModel.provider, targetModel.id)}`,
    );
  }

  async function handleRouteCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const argText = command.args.trim();
    if (!argText || argText.toLowerCase() === "status" || argText.toLowerCase() === "edit") {
      const sessionState = await deps.getActiveSession(identity, conversationTarget);
      const userState = await deps.readTargetState(identity, conversationTarget);
      if (argText.toLowerCase() === "edit") {
        if (!deps.selectCommandOption) {
          await deps.sendTextReply(identity, conversationTarget, "这里不能打开模型路由设置，请使用 /route on|off 直接修改。");
          return;
        }
        const selection = await deps.selectCommandOption({
          identity,
          conversationTarget,
          commandName: "route",
          permissionArgs: "on",
          title: "模型路由",
          question: `当前状态：${getModelRoutingConfig(userState).enabled ? "开启" : "关闭"}`,
          placeholder: "选择路由状态",
          options: [
            { label: "开启", value: "on" },
            { label: "关闭", value: "off" },
          ],
        });
        if (selection.status !== "answered" || !selection.selected) return;
        await handleRouteCommand(identity, { name: "route", args: selection.selected }, conversationTarget);
        return;
      }
      const reply = handleBridgeCommand(command, {
        openId,
        currentModel: getCurrentModelLabel(sessionState.piSession),
        modelRouting: getModelRoutingConfig(userState),
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    const parsed = parseOnOffArgs(command.args, "route");
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const userState = await deps.ensureTargetState(identity, conversationTarget, sessionState);
    userState.modelRouting = getModelRoutingConfig(userState);

    if (parsed.enabled && !hasCompleteModelRoutingConfig(userState)) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        "请先设置 router/light/heavy 三类模型。\n\n用法：/model router <模型>、/model light <模型>、/model heavy <模型>。",
      );
      return;
    }

    userState.modelRouting.enabled = parsed.enabled;
    userState.updatedAt = new Date().toISOString();
    await deps.writeTargetState(identity, conversationTarget, userState);

    const reply = handleBridgeCommand(command, {
      openId,
      currentModel: getCurrentModelLabel(sessionState.piSession),
      modelRouting: getModelRoutingConfig(userState),
      routeEnabled: parsed.enabled,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  return {
    openModelSwitchPanel,
    handleModelSwitchCardAction,
    handleModelCommand,
    handleRouteCommand,
  };
}

function formatSlotSelectionLabel(slot: string): string {
  if (slot === "router") return "路由";
  if (slot === "light") return "轻量";
  return "主";
}
