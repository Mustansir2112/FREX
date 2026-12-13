/**
 * OpenAI-compatible provider adapter.
 * Supports OpenAI, Groq, Google Gemini (via generative language API compat),
 * Astra, OpenRouter, DeepSeek, and local LLMs.
 */
import type { Usage } from 'frex-shared';
import { PROPOSE_PATCH_TOOL, SYSTEM_PROMPT, stripLineNumbers, type ComposedBlocks } from '../composer.js';
import {
  allowedFilesFromBlocks,
  EMPTY_USAGE,
  ProviderError,
  toPatch,
  type PatchRequest,
  type Provider,
  type ProviderResult,
  type StreamHandlers,
} from './types.js';

export type OpenAICompatibleOptions = {
  name: string;
  apiKey: string;
  baseURL: string;
  defaultModel: string;
};

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
};

export class OpenAICompatibleProvider implements Provider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly defaultModel: string;

  constructor(opts: OpenAICompatibleOptions) {
    this.name = opts.name;
    this.apiKey = opts.apiKey;
    this.baseURL = opts.baseURL.replace(/\/+$/, '');
    this.defaultModel = opts.defaultModel;
  }

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    const messages = buildOpenAIMessages(req.blocks, req.history as ChatMessage[]);
    const targetFile = fileFromBlocks(req.blocks);
    const model = req.model || this.defaultModel;

    const toolCalls = new Map<number, { id: string; name: string; args: string }>();
    let finishReason: string | null = null;
    let usage: Usage = { ...EMPTY_USAGE };

    const url = `${this.baseURL}/chat/completions`;
    let response: Response;

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          tools: [
            {
              type: 'function',
              function: {
                name: PROPOSE_PATCH_TOOL.name,
                description: PROPOSE_PATCH_TOOL.description,
                parameters: PROPOSE_PATCH_TOOL.input_schema,
              },
            },
          ],
          tool_choice: 'required',
          temperature: 0.1,
          stream: true,
        }),
        signal: req.signal,
      });
    } catch (networkErr) {
      if (networkErr instanceof Error && networkErr.name === 'AbortError') {
        throw new ProviderError('aborted', false);
      }
      throw new ProviderError(`Could not reach ${this.name} (${(networkErr as Error).message})`, true);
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
      // 401/403 (invalid key / quota), 429 (rate limit), 408/5xx (timeout / server down) are retryable for failover
      const retryable = status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
      throw new ProviderError(`${this.name} HTTP ${status}: ${parsedErr}`, retryable);
    }

    if (!response.body) {
      throw new ProviderError(`${this.name} returned empty response body`, true);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (dataStr === '[DONE]') continue;

          let chunk: any;
          try {
            chunk = JSON.parse(dataStr);
          } catch {
            continue;
          }

          const choice = chunk.choices?.[0];
          if (choice?.delta?.content) {
            handlers.onDelta?.(choice.delta.content);
          }
          if (choice?.delta?.tool_calls) {
            for (const tc of choice.delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0;
              const entry = toolCalls.get(idx) ?? { id: '', name: '', args: '' };
              if (tc.id) entry.id = tc.id;
              if (tc.function?.name) entry.name = tc.function.name;
              if (tc.function?.arguments) entry.args += tc.function.arguments;
              toolCalls.set(idx, entry);
            }
          }
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
          }
          if (chunk.usage) {
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            };
          }
        }
      }
    } catch (readErr) {
      if (readErr instanceof Error && readErr.name === 'AbortError') {
        throw new ProviderError('aborted', false);
      }
      throw new ProviderError(`Error reading stream from ${this.name}: ${(readErr as Error).message}`, true);
    }

    if (finishReason === 'length') {
      throw new ProviderError(`${this.name} response hit token limit before completing`, true);
    }

    const primaryCall =
      [...toolCalls.values()].find((t) => t.name === PROPOSE_PATCH_TOOL.name) ??
      toolCalls.get(0);
    const toolCallId = primaryCall?.id ?? '';
    const toolCallName = primaryCall?.name ?? '';
    const accumulatedArgs = primaryCall?.args ?? '';

    if (!accumulatedArgs.trim()) {
      throw new ProviderError(`${this.name} returned no propose_patch call`, true);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(accumulatedArgs);
    } catch (err) {
      throw new ProviderError(
        `${this.name} returned invalid JSON for propose_patch: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }

    const allowed = req.allowedFiles ? new Set(req.allowedFiles) : allowedFilesFromBlocks(req.blocks);
    const result = toPatch(parsed, targetFile, stripLineNumbers, allowed.size > 0 ? allowed : undefined);
    if ('error' in result) {
      throw new ProviderError(`invalid patch from ${this.name}: ${result.error}`, true);
    }

    const assistantMsg: ChatMessage = {
      role: 'assistant',
      tool_calls: [
        {
          id: toolCallId || 'call_propose_patch',
          type: 'function',
          function: {
            name: toolCallName || 'propose_patch',
            arguments: accumulatedArgs,
          },
        },
      ],
    };
    const toolMsg: ChatMessage = {
      role: 'tool',
      tool_call_id: toolCallId || 'call_propose_patch',
      content: 'Patch evaluated',
    };

    return {
      patch: result.patch,
      usage,
      history: [...messages, assistantMsg, toolMsg],
    };
  }
}

export function buildOpenAIMessages(blocks: ComposedBlocks, history: ChatMessage[]): ChatMessage[] {
  if (history.length === 0) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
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

