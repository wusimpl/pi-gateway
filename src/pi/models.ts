import type { ModelRegistry } from "@mariozechner/pi-coding-agent";
import type { ModelPreference } from "../types.js";
import { getModelRegistry } from "./runtime.js";

type RuntimeModel = Awaited<ReturnType<ModelRegistry["getAvailable"]>>[number];

export interface AvailableModelInfo {
  order: number;
  provider: string;
  id: string;
  name?: string;
  label: string;
  model: RuntimeModel;
}

export interface ParsedModelReference {
  provider: string;
  id: string;
}

export function parseModelSelectionOrder(rawRef: string): number | null {
  const trimmed = rawRef.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }

  const order = Number.parseInt(trimmed, 10);
  return order >= 1 ? order : null;
}

export function parseModelReference(rawRef: string): ParsedModelReference | null {
  const trimmed = rawRef.trim();
  const separatorIndex = trimmed.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex === trimmed.length - 1) {
    return null;
  }

  const provider = trimmed.slice(0, separatorIndex).trim();
  const id = trimmed.slice(separatorIndex + 1).trim();
  if (!provider || !id) {
    return null;
  }

  return { provider, id };
}

type ModelRegistryLike = Pick<ModelRegistry, "getAvailable">;

const excludedProviders = new Set([
  "google",
]);

const excludedModels = new Set([
  "deepseek/deepseek-v4-flash",
  "deepseek/deepseek-v4-pro",
]);

export async function listAvailableModels(
  registry: ModelRegistryLike = getModelRegistry(),
): Promise<AvailableModelInfo[]> {
  const models = await registry.getAvailable();

  return [...models]
    .filter((model) =>
      !excludedProviders.has(model.provider.toLowerCase())
      && !excludedModels.has(formatModelLabel(model.provider, model.id)),
    )
    .sort((left, right) => {
      const providerCompare = left.provider.localeCompare(right.provider);
      if (providerCompare !== 0) {
        return providerCompare;
      }
      return left.id.localeCompare(right.id);
    })
    .map((model, index) => ({
      order: index + 1,
      provider: model.provider,
      id: model.id,
      name: model.name,
      label: formatModelLabel(model.provider, model.id),
      model,
    }));
}

export function filterAvailableModels(
  models: AvailableModelInfo[],
  providerFilter?: string,
): AvailableModelInfo[] {
  const trimmed = providerFilter?.trim();
  if (!trimmed) {
    return models;
  }

  const normalizedProvider = trimmed.toLowerCase();
  return models.filter((model) => model.provider.toLowerCase() === normalizedProvider);
}

export async function findAvailableModel(
  rawRef: string,
  registry: ModelRegistryLike = getModelRegistry(),
): Promise<AvailableModelInfo | null> {
  const models = await listAvailableModels(registry);

  const order = parseModelSelectionOrder(rawRef);
  if (order !== null) {
    return models.find((model) => model.order === order) ?? null;
  }

  const parsed = parseModelReference(rawRef);
  if (parsed) {
    const exact = models.find(
      (model) => model.provider === parsed.provider && model.id === parsed.id,
    );
    if (exact) {
      return exact;
    }

    const providerLower = parsed.provider.toLowerCase();
    const idLower = parsed.id.toLowerCase();
    const caseInsensitiveMatches = models.filter(
      (model) =>
        model.provider.toLowerCase() === providerLower && model.id.toLowerCase() === idLower,
    );
    if (caseInsensitiveMatches.length === 1) {
      return caseInsensitiveMatches[0];
    }
  }

  // 支持按模型 id 精确匹配或关键词唯一子串匹配，降低手打完整 provider/id 的成本
  const keyword = rawRef.trim().toLowerCase();
  if (!keyword) {
    return null;
  }

  const exactIdMatches = models.filter((model) => model.id.toLowerCase() === keyword);
  if (exactIdMatches.length === 1) {
    return exactIdMatches[0];
  }

  const fuzzyMatches = models.filter(
    (model) =>
      model.label.toLowerCase().includes(keyword)
      || model.id.toLowerCase().includes(keyword)
      || (model.name?.toLowerCase().includes(keyword) ?? false),
  );
  return fuzzyMatches.length === 1 ? fuzzyMatches[0] : null;
}

export function formatModelLabel(provider: string, id: string): string {
  return `${provider}/${id}`;
}

/** 将最新使用的模型置顶并去重，用于卡片快捷切换按钮 */
export function recordRecentModel(
  recentModels: readonly ModelPreference[] | undefined,
  model: ModelPreference,
  maxCount: number = 6,
): ModelPreference[] {
  const normalized: ModelPreference = {
    provider: model.provider.trim(),
    id: model.id.trim(),
  };
  if (!normalized.provider || !normalized.id) {
    return [...(recentModels ?? [])];
  }

  const next: ModelPreference[] = [normalized];
  for (const item of recentModels ?? []) {
    if (!item?.provider?.trim() || !item?.id?.trim()) continue;
    if (item.provider === normalized.provider && item.id === normalized.id) continue;
    next.push({ provider: item.provider.trim(), id: item.id.trim() });
    if (next.length >= maxCount) break;
  }
  return next;
}
