import { Type } from "@mariozechner/pi-ai";
import {
  defineTool,
  type ExtensionFactory,
} from "@mariozechner/pi-coding-agent";

export interface WebSearchOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

interface WebSearchParams {
  query: string;
  limit?: number;
  language?: string;
  country?: string;
  freshness?: "day" | "week" | "month" | "year";
  dateAfter?: string;
  dateBefore?: string;
  domainFilter?: string[];
}

interface TavilyResult {
  title: string;
  url: string;
  content: string;
  score: number;
  raw_content: string | null;
  favicon?: string;
  images?: Array<{ url: string; description?: string }>;
  id?: string;
}

interface TavilyResponse {
  query: string;
  answer?: string;
  images?: Array<{ url: string; description?: string }>;
  results: TavilyResult[];
  response_time?: string;
  usage?: { credits?: number };
  request_id?: string;
}

interface TavilyErrorResponse {
  detail?: { error?: string } | string;
}

const DEFAULT_BASE_URL = "https://api.tavily.com";
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
const MIN_LIMIT = 1;

// ISO 3166-1 alpha-2 代码 → Tavily country 枚举（英文国家名）
const COUNTRY_MAP: Record<string, string> = {
  cn: "china",
  us: "united states",
  uk: "united kingdom",
  gb: "united kingdom",
  jp: "japan",
  kr: "south korea",
  de: "germany",
  fr: "france",
  it: "italy",
  es: "spain",
  ru: "russia",
  in: "india",
  br: "brazil",
  ca: "canada",
  au: "australia",
  sg: "singapore",
  hk: "hong kong",
  tw: "taiwan",
  nl: "netherlands",
  se: "sweden",
  ch: "switzerland",
  ie: "ireland",
  nz: "new zealand",
  th: "thailand",
  vn: "vietnam",
  my: "malaysia",
  ph: "philippines",
  id: "indonesia",
  mx: "mexico",
  tr: "turkey",
  il: "israel",
  ae: "united arab emirates",
};

function toToolResult(details: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(details, null, 2),
      },
    ],
    details,
  };
}

function normalizeArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {};
  }

  const raw = args as Record<string, unknown>;
  return {
    ...raw,
    query: raw.query ?? raw.question ?? raw.q,
    domainFilter: raw.domainFilter ?? raw.domain_filter ?? raw.include_domains ?? raw.includeDomains,
  };
}

function clampLimit(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < MIN_LIMIT) return MIN_LIMIT;
  if (rounded > MAX_LIMIT) return MAX_LIMIT;
  return rounded;
}

function sanitizeDomainFilter(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!trimmed) continue;
    if (!result.includes(trimmed)) result.push(trimmed);
  }
  return result;
}

function mapCountry(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toLowerCase();
  if (!code) return undefined;
  // 已经是英文国家名（如 "china"）则直接透传
  if (/^[a-z ]+$/.test(code) && code.length > 2) return code;
  return COUNTRY_MAP[code];
}

function isValidDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : undefined;
}

export function createWebSearchExtension(options: WebSearchOptions = {}): ExtensionFactory {
  const apiKey = options.apiKey?.trim() || "";
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  const requestFetch = options.fetch ?? fetch;

  const searchTool = defineTool({
    name: "web_search",
    label: "网页搜索",
    description:
      "通过 Tavily Search API 搜索公开网页结果，返回标题、URL 和摘要。支持按时间、地区和站点过滤。",
    promptSnippet:
      "web_search: 搜索公开网页结果，只返回标题、摘要和 URL，不读取网页全文。按语言、地区、时间和站点过滤。",
    promptGuidelines: [
      "web_search 是默认主搜索工具，底层由 Tavily Search API 提供。",
      "调用 web_search 时，提取 2-5 个核心关键词作为 query，而不是直接扔一段完整句子。",
      "需要按时间过滤时传 freshness（day/week/month/year，会自动切到新闻源）；需要限定域名时传 domainFilter。",
      "只返回摘要不返回全文。需要抓取全文时，对感兴趣的 URL 使用 webclaw。",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "搜索关键词。" }),
      limit: Type.Optional(Type.Number({ description: "返回结果数，1-20，默认 10。" })),
      language: Type.Optional(Type.String({ description: "语言代码，例如 zh-CN、en-US。Tavily 暂不支持，忽略。" })),
      country: Type.Optional(Type.String({ description: "地区代码，例如 cn、us（仅 general 搜索生效）。" })),
      freshness: Type.Optional(
        Type.Union([
          Type.Literal("day"),
          Type.Literal("week"),
          Type.Literal("month"),
          Type.Literal("year"),
        ]),
      ),
      dateAfter: Type.Optional(Type.String({ description: "起始日期，格式 YYYY-MM-DD。" })),
      dateBefore: Type.Optional(Type.String({ description: "结束日期，格式 YYYY-MM-DD。" })),
      domainFilter: Type.Optional(Type.Array(Type.String(), { description: "限定域名列表。" })),
    }),
    prepareArguments: normalizeArgs as any,
    async execute(_toolCallId, params: WebSearchParams, signal) {
      const query = params.query?.trim();
      if (!query) {
        throw new Error("query 不能为空");
      }
      if (!apiKey) {
        throw new Error("网页搜索未配置 TAVILY_API_KEY");
      }

      const limit = clampLimit(params.limit, DEFAULT_LIMIT);
      const freshness = params.freshness ?? undefined;
      const dateAfter = isValidDate(params.dateAfter);
      const dateBefore = isValidDate(params.dateBefore);
      const country = mapCountry(params.country);
      const domainFilter = sanitizeDomainFilter(params.domainFilter);

      // Tavily 的 time_range 只对新闻搜索生效；传了 freshness 时切到 news topic
      const topic = freshness ? "news" : "general";

      const body: Record<string, unknown> = {
        query,
        topic,
        search_depth: "basic",
        max_results: limit,
        include_answer: false,
        include_domains: domainFilter,
      };
      if (freshness) body.time_range = freshness;
      if (dateAfter) body.start_date = dateAfter;
      if (dateBefore) body.end_date = dateBefore;
      if (country && topic === "general") body.country = country;

      let data: TavilyResponse;
      try {
        const response = await requestFetch(`${baseUrl}/search`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal,
        });
        const text = await response.text();
        if (!response.ok) {
          let detail = "";
          try {
            const parsed = JSON.parse(text) as TavilyErrorResponse;
            detail = typeof parsed.detail === "string" ? parsed.detail : parsed.detail?.error ?? "";
          } catch {
            detail = text.slice(0, 300);
          }
          throw new Error(`网页搜索请求失败: ${response.status}${detail ? ` ${detail}` : ""}`);
        }
        if (!text.trim()) {
          throw new Error("网页搜索返回空响应");
        }
        try {
          data = JSON.parse(text) as TavilyResponse;
        } catch {
          throw new Error("网页搜索返回格式无效");
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("网页搜索")) {
          throw err;
        }
        throw new Error(`网页搜索请求异常: ${err instanceof Error ? err.message : String(err)}`);
      }

      const results = data.results ?? [];

      return toToolResult({
        query,
        resultCount: results.length,
        totalResults: results.length,
        results: results.map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content,
          publishedDate: null,
          engine: "tavily",
          category: topic,
          score: r.score,
        })),
        answer: data.answer?.trim() ? data.answer : undefined,
      });
    },
  });

  return (pi) => {
    pi.registerTool(searchTool);
  };
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
