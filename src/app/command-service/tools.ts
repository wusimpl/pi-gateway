import type { ConversationTarget } from "../../conversation.js";
import { getSessionDefaultToolNames } from "../../pi/sessions.js";
import type { UserIdentity, UserState } from "../../types.js";
import { handleBridgeCommand, type BridgeCommand } from "../commands.js";
import { canEnableToolName } from "../tool-access.js";
import {
  dedupeToolNames,
  getToolConfigSession,
} from "./helpers.js";
import {
  parseSkillFolderArgs,
  parseToolCallsArgs,
  parseToolsArgs,
} from "./parsers.js";
import {
  buildToolStatusList,
  formatToolsActionReply,
} from "./replies.js";
import type { CommandOptionSelector, CommandReplySender, CommandSessionState, TargetStateAccess } from "./types.js";

interface ToolsCommandHandlersDeps extends TargetStateAccess {
  selectCommandOption?: CommandOptionSelector;
  sendTextReply: CommandReplySender;
  sendCommandReply: CommandReplySender;
}

export function createToolsCommandHandlers(deps: ToolsCommandHandlersDeps) {
  async function handleToolsCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const toolSession = getToolConfigSession(sessionState.piSession);
    if (!toolSession) {
      await deps.sendTextReply(identity, conversationTarget, "当前 session 不支持 tool 配置。");
      return;
    }

    const allToolNames = toolSession.getAllTools().map((tool) => tool.name);
    const allToolNameSet = new Set(allToolNames);
    let currentActiveTools = dedupeToolNames(toolSession.getActiveToolNames().filter((name) => allToolNameSet.has(name)));
    const filteredActiveTools = currentActiveTools.filter((name) => canEnableToolName(name, identity, conversationTarget));
    if (filteredActiveTools.length !== currentActiveTools.length) {
      currentActiveTools = filteredActiveTools;
      toolSession.setActiveToolsByName(currentActiveTools);
      await persistTargetToolSelection(identity, conversationTarget, sessionState, currentActiveTools);
    }

    const parsed = parseToolsArgs(command.args);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    if (parsed.action === "show") {
      await deps.sendCommandReply(
        identity,
        conversationTarget,
        handleBridgeCommand(command, {
          openId,
          tools: buildToolStatusList(allToolNames, currentActiveTools),
        }),
      );
      return;
    }

    if (parsed.action === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开工具管理，请使用 /tools on|off|set|reset 直接修改。");
        return;
      }
      const actionSelection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "tools",
        permissionArgs: "on read",
        title: "管理工具",
        question: `当前已启用 ${currentActiveTools.length}/${allToolNames.length} 个工具。`,
        placeholder: "选择操作",
        options: [
          { label: "启用工具", value: "on" },
          { label: "禁用工具", value: "off" },
          { label: "设为指定集合", value: "set" },
          { label: "恢复默认", value: "reset" },
        ],
      });
      if (actionSelection.status !== "answered" || !actionSelection.selected) return;
      if (actionSelection.selected === "reset") {
        await handleToolsCommand(identity, { name: "tools", args: "reset" }, conversationTarget);
        return;
      }
      const activeToolSet = new Set(currentActiveTools);
      const selectableTools = allToolNames.filter((name) => {
        if (actionSelection.selected === "on") {
          return !activeToolSet.has(name) && canEnableToolName(name, identity, conversationTarget);
        }
        if (actionSelection.selected === "off") {
          return activeToolSet.has(name);
        }
        return canEnableToolName(name, identity, conversationTarget);
      });
      if (selectableTools.length === 0) {
        await deps.sendTextReply(
          identity,
          conversationTarget,
          formatEmptyToolSelectionReply(actionSelection.selected),
        );
        return;
      }
      const toolSelection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "tools",
        permissionArgs: `${actionSelection.selected} ${selectableTools[0]}`,
        title: `${formatToolActionLabel(actionSelection.selected)}工具`,
        question: formatToolSelectionQuestion(actionSelection.selected, selectableTools.length),
        placeholder: "选择工具",
        options: selectableTools.map((name) => ({ label: name, value: name })),
        multiple: true,
        selectedValues: actionSelection.selected === "set" ? currentActiveTools : undefined,
      });
      if (toolSelection.status !== "answered" || !toolSelection.selectedValues?.length) return;
      await handleToolsCommand(identity, {
        name: "tools",
        args: `${actionSelection.selected} ${toolSelection.selectedValues.join(" ")}`,
      }, conversationTarget);
      return;
    }

    if (parsed.action === "reset") {
      const unfilteredDefaultTools = dedupeToolNames(
        getSessionDefaultToolNames(toolSession, conversationTarget).filter((name) => allToolNameSet.has(name)),
      );
      const restrictedDefaultTools = unfilteredDefaultTools.filter(
        (name) => !canEnableToolName(name, identity, conversationTarget),
      );
      const defaultTools = restrictedDefaultTools.length > 0
        ? unfilteredDefaultTools.filter((name) => canEnableToolName(name, identity, conversationTarget))
        : unfilteredDefaultTools;
      toolSession.setActiveToolsByName(defaultTools);
      await persistTargetToolSelection(identity, conversationTarget, sessionState, defaultTools);
      const reply = appendHostMachineToolRestriction(
        formatToolsActionReply("reset", [], defaultTools, allToolNames),
        restrictedDefaultTools,
        conversationTarget,
      );
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    const action = parsed.action;
    if (action !== "on" && action !== "off" && action !== "set") {
      await deps.sendTextReply(identity, conversationTarget, "tools 参数解析失败。");
      return;
    }

    const requestedTools = dedupeToolNames(parsed.toolNames);
    const restrictedRequestedTools = action === "on" || action === "set"
      ? requestedTools.filter((name) => !canEnableToolName(name, identity, conversationTarget))
      : [];
    if (restrictedRequestedTools.length > 0) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        formatHostMachineToolRestriction(restrictedRequestedTools, conversationTarget),
      );
      return;
    }

    const missingTools = requestedTools.filter((tool) => !allToolNameSet.has(tool));
    if (missingTools.length > 0) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        `这些 tools 不存在：${missingTools.join(", ")}。\n\n先用 /tools 看当前 session 里的可用 tools。`,
      );
      return;
    }

    let nextActiveTools = currentActiveTools;
    if (action === "on") {
      nextActiveTools = dedupeToolNames([...currentActiveTools, ...requestedTools]);
    } else if (action === "off") {
      const disabledTools = new Set(requestedTools);
      nextActiveTools = currentActiveTools.filter((tool) => !disabledTools.has(tool));
    } else if (action === "set") {
      nextActiveTools = requestedTools;
    }

    toolSession.setActiveToolsByName(nextActiveTools);
    await persistTargetToolSelection(identity, conversationTarget, sessionState, nextActiveTools);
    await deps.sendCommandReply(identity, conversationTarget, formatToolsActionReply(action, requestedTools, nextActiveTools, allToolNames));
  }

  async function persistTargetToolSelection(
    identity: UserIdentity,
    conversationTarget: ConversationTarget | undefined,
    sessionState: CommandSessionState,
    enabledTools: string[],
  ): Promise<void> {
    const userState = await deps.ensureTargetState(identity, conversationTarget, sessionState);
    userState.enabledTools = [...enabledTools];
    userState.updatedAt = new Date().toISOString();
    await deps.writeTargetState(identity, conversationTarget, userState);
  }

  async function handleToolCallsCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const parsed = parseToolCallsArgs(command.args);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const existingState = await deps.readTargetState(identity, conversationTarget);
    const now = new Date().toISOString();
    const userState: UserState = existingState ?? {
      activeSessionId: sessionState.activeSessionId,
      piSessionFile: sessionState.piSession.sessionFile ?? undefined,
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
    };

    if (parsed.kind === "show") {
      const reply = handleBridgeCommand(command, {
        openId,
        toolCallsDisplayMode: userState.toolCallsDisplayMode ?? "off",
        toolCallsVisibleCount: userState.toolCallsVisibleCount ?? 5,
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    if (parsed.kind === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开工具调用展示设置，请使用 /toolcalls off|name|focus|full 或 /toolcalls count <1-20> 直接修改。");
        return;
      }
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "toolcalls",
        permissionArgs: "name",
        title: "工具调用展示",
        question: `当前模式：${userState.toolCallsDisplayMode ?? "off"}\n显示数量：${userState.toolCallsVisibleCount ?? 5}`,
        placeholder: "选择展示设置",
        options: [
          { label: "关闭展示", value: "off" },
          { label: "只显示工具名", value: "name" },
          { label: "聚焦展示", value: "focus" },
          { label: "完整详情", value: "full" },
          ...Array.from({ length: 20 }, (_, index) => ({
            label: `显示最近 ${index + 1} 次`,
            value: `count ${index + 1}`,
          })),
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleToolCallsCommand(identity, { name: "toolcalls", args: selection.selected }, conversationTarget);
      return;
    }

    if (parsed.kind === "set-mode") {
      userState.toolCallsDisplayMode = parsed.mode;
    } else {
      userState.toolCallsVisibleCount = parsed.count;
    }
    userState.updatedAt = new Date().toISOString();
    await deps.writeTargetState(identity, conversationTarget, userState);
    const reply = handleBridgeCommand(command, {
      openId,
      toolCallsDisplayMode: userState.toolCallsDisplayMode ?? "off",
      toolCallsVisibleCount: userState.toolCallsVisibleCount ?? 5,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function handleSkillFolderCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const parsed = parseSkillFolderArgs(command.args);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    const existingUserState = await deps.readTargetState(identity, conversationTarget);
    if (parsed.kind === "show") {
      const reply = handleBridgeCommand(command, {
        openId,
        globalAgentsSkillsEnabled: existingUserState?.globalAgentsSkillsEnabled === true,
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    if (parsed.kind === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开私有技能目录设置，请使用 /skill-folder on|off 直接修改。");
        return;
      }
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "skill-folder",
        permissionArgs: "on",
        title: "私有技能目录",
        question: `当前状态：${existingUserState?.globalAgentsSkillsEnabled === true ? "开启" : "关闭"}\n修改后新会话生效。`,
        placeholder: "选择状态",
        options: [
          { label: "开启", value: "on" },
          { label: "关闭", value: "off" },
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleSkillFolderCommand(identity, { name: "skill-folder", args: selection.selected }, conversationTarget);
      return;
    }

    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const userState = await deps.ensureTargetState(identity, conversationTarget, sessionState);
    userState.globalAgentsSkillsEnabled = parsed.enabled;
    userState.updatedAt = new Date().toISOString();
    await deps.writeTargetState(identity, conversationTarget, userState);

    const reply = handleBridgeCommand(command, {
      openId,
      globalAgentsSkillsEnabled: parsed.enabled,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  return {
    handleToolsCommand,
    handleToolCallsCommand,
    handleSkillFolderCommand,
  };
}

function formatToolActionLabel(action: string): string {
  if (action === "on") return "启用";
  if (action === "off") return "禁用";
  return "指定";
}

function formatEmptyToolSelectionReply(action: string): string {
  if (action === "on") return "当前没有可启用的已禁用工具。";
  if (action === "off") return "当前没有已启用的工具可禁用。";
  return "当前没有可选择的工具。";
}

function formatToolSelectionQuestion(action: string, count: number): string {
  if (action === "on") return `当前有 ${count} 个已禁用工具可启用，可多选后点击提交。`;
  if (action === "off") return `当前有 ${count} 个已启用工具可禁用，可多选后点击提交。`;
  return "可多选，选择完成后点击提交。";
}

function appendHostMachineToolRestriction(
  reply: string,
  restrictedTools: string[],
  conversationTarget?: ConversationTarget,
): string {
  if (restrictedTools.length === 0) {
    return reply;
  }
  return `${reply}\n\n${formatHostMachineToolRestriction(restrictedTools, conversationTarget)}`;
}

function formatHostMachineToolRestriction(
  restrictedTools: string[],
  conversationTarget?: ConversationTarget,
): string {
  const toolList = restrictedTools.join(", ");
  if (conversationTarget && conversationTarget.kind !== "p2p") {
    return `群聊中不能启用会直接操作机器人所在电脑的工具：${toolList}。`;
  }
  return `这些工具会直接操作机器人所在的电脑，只能由超级管理员在私聊中启用：${toolList}。`;
}
