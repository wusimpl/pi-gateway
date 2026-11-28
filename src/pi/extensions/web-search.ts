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

interface FormattedSearchResult {
  title: string;
  url: string;
  snippet: string;
  score?: number;
}

interface WebSearchPayload {
  query: string;
  resultCount: number;
  results: FormattedSearchResult[];
  truncated?: boolean;
  answer?: string;
}

const DEFAULT_BASE_URL = "https://api.tavily.com";
const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_TITLE_CHARS = 240;
const MAX_SNIPPET_CHARS = 600;
const MAX_ANSWER_CHARS = 1200;
const MAX_OUTPUT_CHARS = 8000;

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

function toToolResult<T>(payload: T, details: unknown = payload) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload),
      },
    ],
    details,
  };
}

// 合并多余连续空白，减少无意义的换行和空格占用的上下文预算
function normalizeWhitespace(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim();
}

// 按字符上限截断文本，避免切开 UTF-16 代理对，超长时追加省略号
function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return "…";

  let sliceEnd = maxChars - 1;
  const lastCode = text.charCodeAt(sliceEnd - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    sliceEnd -= 1;
  }

  const prefix = text.slice(0, Math.max(0, sliceEnd)).trimEnd();
  return `${prefix}…`;
}

function formatScore(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatSearchResult(result: TavilyResult): FormattedSearchResult {
  const formatted: FormattedSearchResult = {
    title: truncateText(normalizeWhitespace(result.title), MAX_TITLE_CHARS),
    url: typeof result.url === "string" ? result.url.trim() : "",
    snippet: truncateText(normalizeWhitespace(result.content), MAX_SNIPPET_CHARS),
  };
  const score = formatScore(result.score);
  if (score !== undefined) {
    formatted.score = score;
  }
  return formatted;
}

function createSearchPayload(
  query: string,
  results: FormattedSearchResult[],
  truncated: boolean,
  answer?: string,
): WebSearchPayload {
  const payload: WebSearchPayload = {
    query,
    resultCount: results.length,
    results,
  };
  if (truncated) {
    payload.truncated = true;
  }
  if (answer) {
    payload.answer = answer;
  }
  return payload;
}

// 当单条结果导致总输出超预算时，通过二分缩减其 snippet 以适配剩余字符预算
function fitSingleResultToBudget(
  query: string,
  item: FormattedSearchResult,
  answer?: string,
): FormattedSearchResult | undefined {
  const withoutSnippet: FormattedSearchResult = { ...item, snippet: "" };
  if (JSON.stringify(createSearchPayload(query, [withoutSnippet], true, answer)).length > MAX_OUTPUT_CHARS) {
    return undefined;
  }

  let low = 0;
  let high = item.snippet.length;
  let best: FormattedSearchResult = withoutSnippet;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate: FormattedSearchResult = {
      ...item,
      snippet: truncateText(item.snippet, mid),
    };
    const size = JSON.stringify(createSearchPayload(query, [candidate], true, answer)).length;
    if (size <= MAX_OUTPUT_CHARS) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best;
}

// 按总字符预算裁剪搜索结果，优先保留靠前的高分结果
function buildSearchOutput(
  query: string,
  rawResults: TavilyResult[],
  rawAnswer?: string,
): { payload: WebSearchPayload; details: Record<string, unknown> } {
  const formattedResults = rawResults.map(formatSearchResult);
  let answer = rawAnswer ? truncateText(normalizeWhitespace(rawAnswer), MAX_ANSWER_CHARS) : undefined;
  if (answer === "") {
    answer = undefined;
  }

  const fullPayload = createSearchPayload(query, formattedResults, false, answer);
  if (JSON.stringify(fullPayload).length <= MAX_OUTPUT_CHARS) {
    return {
      payload: fullPayload,
      details: { ...fullPayload },
    };
  }

  // 若 answer 本身导致空结果都超预算，先移除 answer 避免挤占核心结果空间
  if (answer && JSON.stringify(createSearchPayload(query, [], true, answer)).length > MAX_OUTPUT_CHARS) {
    answer = undefined;
  }

  const selected: FormattedSearchResult[] = [];
  for (const item of formattedResults) {
    const candidate = [...selected, item];
    const candidatePayload = createSearchPayload(query, candidate, true, answer);
    if (JSON.stringify(candidatePayload).length <= MAX_OUTPUT_CHARS) {
      selected.push(item);
      continue;
    }

    // 首条即超预算时尝试压缩首条摘要；若仍有 answer 占空间则先移除 answer
    if (selected.length === 0) {
      let fitted = fitSingleResultToBudget(query, item, answer);
      if (!fitted && answer) {
        answer = undefined;
        fitted = fitSingleResultToBudget(query, item, undefined);
      }
      if (fitted) {
        selected.push(fitted);
      }
    }
    break;
  }

  const payload = createSearchPayload(query, selected, true, answer);
  return {
    payload,
    details: {
      ...payload,
      rawResultCount: formattedResults.length,
    },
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
      limit: Type.Optional(Type.Number({ description: "返回结果数，1-20，默认 6。" })),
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
      const { payload, details } = buildSearchOutput(query, results, data.answer);

      return toToolResult(payload, details);
    },
  });

  return (pi) => {
    pi.registerTool(searchTool);
  };
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}
