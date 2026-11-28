import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ConversationTarget } from "../conversation.js";
import type { UserIdentity } from "../types.js";

const DEFAULT_WORKSPACE_ROOT = join(homedir(), "code", "pi-workspace");
const DEFAULT_AGENTS_CONTENT = `# 当前聊天工作区规则

本文件只保存当前工作区的项目级规则，不得与跨会话记忆混用。根目录 \`MEMORY.json\` 为网关管理的记忆数据，\`MEMORY.md\` 为自动生成的只读视图。主助手仅可读取，不得修改二者；记忆在 /new 时提炼并经用户确认后保存。
`;

export interface WorkspaceService {
  getWorkspaceRoot(): string;
  getUserWorkspaceDir(identity: UserIdentity): string;
  ensureUserWorkspace(identity: UserIdentity): Promise<string>;
  getConversationWorkspaceDir(identity: UserIdentity, target: ConversationTarget): string;
  ensureConversationWorkspace(identity: UserIdentity, target: ConversationTarget): Promise<string>;
}

export function createWorkspaceService(root: string = DEFAULT_WORKSPACE_ROOT): WorkspaceService {
  function getUserWorkspaceDir(identity: UserIdentity): string {
    const userKey = sanitizeWorkspaceSegment(identity.userId || identity.openId);
    return join(root, userKey);
  }

  async function ensureUserWorkspace(identity: UserIdentity): Promise<string> {
    const dir = getUserWorkspaceDir(identity);
    await mkdir(dir, { recursive: true });
    await ensureAgentsFile(dir);
    return dir;
  }

  function getConversationWorkspaceDir(identity: UserIdentity, target: ConversationTarget): string {
    if (target.kind === "p2p") {
      return getUserWorkspaceDir(identity);
    }

    return join(root, "conversations", sanitizeWorkspaceSegment(target.key));
  }

  async function ensureConversationWorkspace(identity: UserIdentity, target: ConversationTarget): Promise<string> {
    const dir = getConversationWorkspaceDir(identity, target);
    await mkdir(dir, { recursive: true });
    await ensureAgentsFile(dir);
    return dir;
  }

  return {
    getWorkspaceRoot: () => root,
    getUserWorkspaceDir,
    ensureUserWorkspace,
    getConversationWorkspaceDir,
    ensureConversationWorkspace,
  };
}

async function ensureAgentsFile(dir: string): Promise<void> {
  try {
    await writeFile(join(dir, "AGENTS.md"), DEFAULT_AGENTS_CONTENT, { flag: "wx" });
  } catch (err) {
    if (!isFileExistsError(err)) {
      throw err;
    }
  }
}

function isFileExistsError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "EEXIST";
}

function sanitizeWorkspaceSegment(value: string): string {
  const normalized = value.trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  return normalized.length > 0 ? normalized : "unknown-user";
}

let defaultWorkspaceService = createWorkspaceService();

export function setWorkspaceRoot(root: string): void {
  defaultWorkspaceService = createWorkspaceService(root);
}

export function getWorkspaceRoot(): string {
  return defaultWorkspaceService.getWorkspaceRoot();
}

export function getUserWorkspaceDir(identity: UserIdentity): string {
  return defaultWorkspaceService.getUserWorkspaceDir(identity);
}

export async function ensureUserWorkspace(identity: UserIdentity): Promise<string> {
  return defaultWorkspaceService.ensureUserWorkspace(identity);
}

export function getConversationWorkspaceDir(identity: UserIdentity, target: ConversationTarget): string {
  return defaultWorkspaceService.getConversationWorkspaceDir(identity, target);
}

export async function ensureConversationWorkspace(identity: UserIdentity, target: ConversationTarget): Promise<string> {
  return defaultWorkspaceService.ensureConversationWorkspace(identity, target);
}
