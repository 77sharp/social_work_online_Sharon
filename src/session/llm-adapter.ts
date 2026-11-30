/**
 * Pluggable LLM adapter (M2).
 *
 * The generator never talks to a model directly — it goes through this
 * interface. That keeps M2 offline-verifiable: `MockAdapter` produces a
 * deterministic answer, while `OpenAICompatAdapter` only works when it is
 * explicitly configured through environment variables.
 */

/**
 * A dialogue turn as seen by the model.
 *
 * M4 adds the two new speakers of the topologies: `family` (a relative in
 * the family channel) and `avatar` (the virtual peer). Both are addressed
 * to the model as a *user* turn — they are participants in the session,
 * not the assistant.
 */
export interface LlmTurn {
  role: 'client' | 'worker' | 'family' | 'avatar';
  text: string;
}

/** The input of one completion request. */
export interface LlmInput {
  /** System prompt, already assembled by the generator. */
  system: string;
  /** Conversation so far, oldest first. */
  turns: LlmTurn[];
  /** Injected constraints: ethics first, language card second, moves last. */
  constraints: string[];
  /** The conversation moves of this turn (convenience for the mock). */
  moves?: string[];
  /** The response format requested from the endpoint (M3). */
  responseFormat?: ResponseFormat;
  /** Extra metadata for adapters that support it. */
  meta?: Record<string, unknown>;
}

/** The result of one completion request. */
export interface LlmResult {
  text: string;
  /** Which adapter produced the text. */
  adapter?: string;
}

/**
 * The response format requested from the endpoint.
 *
 * `json` asks for a JSON object; `json_schema` additionally pins the shape.
 * M3 uses it for the structured extraction call.
 */
export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json' }
  | { type: 'json_schema'; jsonSchema: Record<string, unknown> };

/** The pluggable generation interface. */
export interface LlmAdapter {
  complete(input: LlmInput): Promise<LlmResult>;
  /** Whether the adapter can run right now. */
  isAvailable(): boolean;
  /** Short identifier used in traces. */
  readonly name: string;
}

/** Configuration of the OpenAI-compatible adapter. */
export interface OpenAICompatOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

/** Environment variable names read by the OpenAI-compatible adapter. */
export const ENV_BASE_URL = 'OPENAI_BASE_URL';
export const ENV_API_KEY = 'OPENAI_API_KEY';
export const ENV_MODEL = 'SOCIALWORK_MODEL';

/** Translate the response format into the API wire format. */
export function toApiResponseFormat(format: ResponseFormat): Record<string, unknown> {
  if (format.type === 'json') return { type: 'json_object' };
  if (format.type === 'json_schema') {
    return {
      type: 'json_schema',
      json_schema: {
        name: 'structured_output',
        strict: true,
        schema: format.jsonSchema,
      },
    };
  }
  return { type: 'text' };
}

/**
 * Adapter for any OpenAI-compatible chat completions endpoint.
 *
 * Constructing it never fails: without configuration the adapter reports
 * `isAvailable() === false` and only `complete()` raises an error.
 */
export class OpenAICompatAdapter implements LlmAdapter {
  readonly name = 'openai-compat';

  private readonly baseUrl: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly model: string;

  constructor(options: OpenAICompatOptions = {}) {
    this.baseUrl = options.baseUrl ?? process.env[ENV_BASE_URL];
    this.apiKey = options.apiKey ?? process.env[ENV_API_KEY];
    this.model = options.model ?? process.env[ENV_MODEL] ?? 'gpt-4o-mini';
  }

  /** True when both an endpoint and a key are configured. */
  isAvailable(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  /** Perform one chat completion. */
  async complete(input: LlmInput): Promise<LlmResult> {
    if (!this.isAvailable()) {
      throw new Error(
        `OpenAICompatAdapter 未配置：请设置 ${ENV_BASE_URL} 与 ${ENV_API_KEY} 环境变量`,
      );
    }
    const messages = [
      { role: 'system', content: input.system },
      ...input.turns.map((turn) => ({
        // Only the social worker speaks as the assistant; the client, the
        // relatives and the virtual peer are all addressed as a user turn.
        role: turn.role === 'worker' ? 'assistant' : 'user',
        content: turn.text,
      })),
    ];
    const response = await fetch(`${this.baseUrl!.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.3,
        ...(input.responseFormat ? { response_format: toApiResponseFormat(input.responseFormat) } : {}),
      }),
    });
    if (!response.ok) {
      throw new Error(`模型调用失败：HTTP ${response.status} ${await response.text()}`);
    }
    const payload = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = payload.choices?.[0]?.message?.content ?? '';
    return { text, adapter: this.name };
  }
}
