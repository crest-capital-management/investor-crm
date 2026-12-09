import Anthropic from "@anthropic-ai/sdk";

import { createAiMasker, PLACEHOLDER_NOTE, type KnownPeople } from "@/lib/ai-mask";

/**
 * Claude (Anthropic API) helper for the CRM's AI features. Needs ANTHROPIC_API_KEY.
 * Every prompt goes through lib/ai-mask.ts first: personal details are replaced
 * by placeholders before sending and put back in the answer (VAPT package 10).
 */

// Haiku: fast and low-cost, enough for these short summaries, drafts and extractions.
const MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 16000;

let client: Anthropic | null = null;

function getClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not configured.");
  // The SDK retries rate limits, overloads and connection errors itself.
  client ??= new Anthropic({ apiKey, maxRetries: 2 });
  return client;
}

export type AskClaudeOptions = {
  /** The prompt. Personal details in it are hidden before it is sent. */
  prompt: string;
  /** The contact the request is about, so their name and company are hidden too. */
  about: KnownPeople;
  /** When given, Claude must answer with JSON matching this schema. */
  jsonSchema?: Record<string, unknown>;
  /** The answer is JSON without a schema (hidden details are put back JSON-escaped). */
  json?: boolean;
  /** "low" for short everyday tasks; "medium" for reading documents. */
  effort?: "low" | "medium" | "high";
  /** The whole call (with retries) gives up after this long. */
  timeoutMs?: number;
};

/**
 * Sends one request to Claude and returns its text answer, with the hidden
 * details put back. A JSON answer (jsonSchema, or `json: true`) has them put
 * back JSON-escaped, so it still parses.
 */
export async function askClaude(options: AskClaudeOptions): Promise<string> {
  const anthropic = getClient();
  const masker = await createAiMasker(options.about);
  const masked = masker.mask(options.prompt);
  const text = masker.used ? `${PLACEHOLDER_NOTE}\n\n${masked}` : masked;
  // Development only: shows exactly what leaves the server, to check the masking.
  if (process.env.NODE_ENV === "development") console.log(`[ai] prompt as sent:\n${text}`);

  const content: Anthropic.ContentBlockParam[] = [{ type: "text", text }];

  const signal = options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined;

  let response: Anthropic.Message;
  try {
    response = await anthropic.messages.create(
      {
        model: MODEL,
        max_tokens: MAX_TOKENS,
        output_config: {
          effort: options.effort ?? "low",
          ...(options.jsonSchema ? { format: { type: "json_schema", schema: options.jsonSchema } } : {}),
        },
        messages: [{ role: "user", content }],
      },
      { signal },
    );
  } catch (err: unknown) {
    if (signal?.aborted) throw new Error("The AI took too long to respond. Please try again.");
    if (err instanceof Anthropic.AuthenticationError) throw new Error("The Anthropic API key is not valid.");
    if (err instanceof Anthropic.RateLimitError) throw new Error("The AI is busy right now. Please try again in a minute.");
    if (err instanceof Anthropic.APIError) throw new Error(`AI request failed: ${err.message}`);
    throw err;
  }

  if (response.stop_reason === "refusal") {
    throw new Error("The AI declined this request.");
  }
  if (response.stop_reason === "max_tokens") {
    throw new Error("The AI's answer was cut off. Please try again.");
  }

  const answer = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
  if (!answer) throw new Error("The AI returned an empty answer.");
  return masker.unmask(answer, Boolean(options.jsonSchema || options.json));
}

/** Parses a JSON answer from Claude, with a clear error if it is not JSON. */
export function parseClaudeJson(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The AI returned an unexpected response format.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The AI returned an unexpected response format.");
  }
  return parsed as Record<string, unknown>;
}
