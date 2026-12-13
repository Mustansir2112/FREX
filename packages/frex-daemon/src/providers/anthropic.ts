/**
 * Anthropic Claude provider adapter.
 * Uses Anthropic's Messages API with native tool calling (`propose_patch`).
 */
import type { Usage } from 'frex-shared';
import { PROPOSE_PATCH_TOOL, SYSTEM_PROMPT, stripLineNumbers, type ComposedBlocks } from '../composer.js';
import {
  allowedFilesFromBlocks,
  ProviderError,
  toPatch,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

export type AnthropicOptions = {
  apiKey: string;
  baseURL?: string;
  defaultModel?: string;
};

type AnthropicMessage = {
  role: 'user' | 'assistant';
  content: string | Array<
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
    | { type: 'tool_result'; tool_use_id: string; content: string }
  >;
};

export class AnthropicProvider implements Provider {
  readonly name = 'claude';
  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly defaultModel: string;

  constructor(opts: AnthropicOptions) {
    this.apiKey = opts.apiKey;
    this.baseURL = (opts.baseURL || 'https://api.anthropic.com').replace(/\/+$/, '');
    this.defaultModel = opts.defaultModel || 'claude-3-7-sonnet-20250219';
  }

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    const messages = buildAnthropicMessages(req.blocks, req.history as AnthropicMessage[]);
    const targetFile = fileFromBlocks(req.blocks);
    const model = req.model || this.defaultModel;

    let accumulatedArgs = '';
    let toolUseId = '';
    let toolUseName = '';
    let stopReason: string | null = null;
    let inputTokens = 0;
    let outputTokens = 0;

    const url = `${this.baseURL}/v1/messages`;
    let response: Response;

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          system: SYSTEM_PROMPT,
          messages,
          tools: [
            {
              name: PROPOSE_PATCH_TOOL.name,
              description: PROPOSE_PATCH_TOOL.description,
              input_schema: PROPOSE_PATCH_TOOL.input_schema,
            },
          ],
          tool_choice: { type: 'tool', name: PROPOSE_PATCH_TOOL.name },
          stream: true,
        }),
        signal: req.signal,
      });
    } catch (networkErr) {
      if (networkErr instanceof Error && networkErr.name === 'AbortError') {
        throw new ProviderError('aborted', false);
      }
      throw new ProviderError(`Could not reach Anthropic API (${(networkErr as Error).message})`, true);
    }

    if (!response.ok) {
      const errText = await response.text();
      let parsedErr = errText;
      try {
        const json = JSON.parse(errText);
        parsedErr = json.error?.message || json.message || errText;
      } catch {
        // use raw errText
      }

      const status = response.status;
      // 401/403 (unauthorized/invalid key), 429 (rate limit), 529 (overloaded), 5xx (server error)
      const retryable = status === 401 || status === 403 || status === 408 || status === 429 || status === 529 || status >= 500;
      throw new ProviderError(`Anthropic HTTP ${status}: ${parsedErr}`, retryable);
    }

    if (!response.body) {
      throw new ProviderError('Anthropic returned empty response body', true);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          const lines = part.split('\n');
          let eventType = '';
          const dataLines: string[] = [];

          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          const dataStr = dataLines.join('\n');
          if (!dataStr) continue;

          let data: any;
          try {
            data = JSON.parse(dataStr);
          } catch {
            continue;
          }

          if (eventType === 'error') {
            const errType = data.error?.type ?? '';
            const retryable = errType === 'overloaded_error' || errType === 'rate_limit_error' || errType === 'api_error';
            throw new ProviderError(`Anthropic stream error: ${data.error?.message || dataStr}`, retryable);
          }

          if (eventType === 'message_start' && data.message?.usage) {
            inputTokens = data.message.usage.input_tokens ?? 0;
          } else if (eventType === 'content_block_start') {
            const cb = data.content_block;
            if (cb?.type === 'tool_use') {
              toolUseId = cb.id ?? '';
              toolUseName = cb.name ?? '';
            }
          } else if (eventType === 'content_block_delta') {
            const delta = data.delta;
            if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              accumulatedArgs += delta.partial_json;
            } else if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
              handlers.onDelta?.(delta.text);
            }
          } else if (eventType === 'message_delta') {
            if (data.delta?.stop_reason) {
              stopReason = data.delta.stop_reason;
            }
            if (data.usage?.output_tokens) {
              outputTokens = data.usage.output_tokens;
            }
          }
        }
      }
    } catch (readErr) {
      if (readErr instanceof Error && readErr.name === 'AbortError') {
        throw new ProviderError('aborted', false);
      }
      throw new ProviderError(`Error reading stream from Anthropic: ${(readErr as Error).message}`, true);
    }

    if (stopReason === 'max_tokens') {
      throw new ProviderError('Anthropic response hit token limit before completing', true);
    }

    if (!accumulatedArgs.trim()) {
      throw new ProviderError('Anthropic returned no propose_patch call', true);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(accumulatedArgs);
    } catch (err) {
      throw new ProviderError(
        `Anthropic returned invalid JSON for propose_patch: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }

    const allowed = req.allowedFiles ? new Set(req.allowedFiles) : allowedFilesFromBlocks(req.blocks);
    const result = toPatch(parsed, targetFile, stripLineNumbers, allowed.size > 0 ? allowed : undefined);
    if ('error' in result) {
      throw new ProviderError(`invalid patch from Anthropic: ${result.error}`, true);
    }

    const usage: Usage = {
      inputTokens,
      outputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    const assistantMsg: AnthropicMessage = {
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: toolUseId || 'call_propose_patch',
          name: toolUseName || PROPOSE_PATCH_TOOL.name,
          input: parsed as Record<string, unknown>,
        },
      ],
    };

    const userToolResult: AnthropicMessage = {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId || 'call_propose_patch',
          content: 'Patch evaluated',
        },
      ],
    };

    return {
      patch: result.patch,
      usage,
      history: [...messages, assistantMsg, userToolResult],
    };
  }
}

export function buildAnthropicMessages(blocks: ComposedBlocks, history: AnthropicMessage[]): AnthropicMessage[] {
  if (history.length === 0) {
    return [
      {
        role: 'user',
        content: `${blocks.profileBlock}\n\n${blocks.fileBlock}\n\n${blocks.turnBlock}`,
      },
    ];
  }
  return [
    ...history,
    {
      role: 'user',
      content: blocks.turnBlock,
    },
  ];
}

function fileFromBlocks(blocks: ComposedBlocks): string {
  return /<file path="([^"]+)">/.exec(blocks.fileBlock)?.[1] ?? '';
}

