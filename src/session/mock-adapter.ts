/**
 * Deterministic mock adapter (M2).
 *
 * Builds the reply from the injected constraints and the last client message
 * only — no model, no network. The output shape is stable, which makes the
 * M2 tests assertable and lets the whole session layer run offline.
 */

import type { LlmAdapter, LlmInput, LlmResult } from './llm-adapter.js';

/**
 * Extract a few comparable keywords from a client message.
 * Chinese text has no spaces, so phrases are split on punctuation.
 */
export function extractKeywords(text: string, limit = 2): string[] {
  const parts = text
    .split(/[，。！？、；：""''（）()\s,.!?;:]+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (parts.length > 0) return parts.slice(0, limit);
  const trimmed = text.trim();
  return trimmed ? [trimmed.slice(0, 8)] : [];
}

/** The deterministic mock. */
export class MockAdapter implements LlmAdapter {
  readonly name = 'mock';

  /** How often `complete` was called — asserted by the M2 tests. */
  callCount = 0;

  /** The inputs of every call, in order. */
  readonly calls: LlmInput[] = [];

  /** Always available: the mock needs no configuration. */
  isAvailable(): boolean {
    return true;
  }

  /** Produce a deterministic reply. */
  async complete(input: LlmInput): Promise<LlmResult> {
    this.callCount += 1;
    this.calls.push(input);

    const lastClient = [...input.turns].reverse().find((turn) => turn.role === 'client');
    const keywords = extractKeywords(lastClient?.text ?? '');
    const move = input.moves?.[0] ?? input.constraints[input.constraints.length - 1] ?? '';

    const empathy = keywords.length > 0
      ? `我听到你说「${keywords.join('」「')}」，这听起来不容易。`
      : '我听到你刚才说的内容，这听起来不容易。';
    const action = move ? `我们先从这一步开始：${move}` : '你愿意先跟我说说最近发生了什么吗？';
    const text = `${empathy}${action}`;

    return { text, adapter: this.name };
  }
}
