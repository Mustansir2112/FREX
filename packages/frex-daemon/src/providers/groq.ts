/**
 * Groq (and OpenAI-compatible / Gemini) provider.
 * Uses Groq's high-speed inference with tool calling (propose_patch).
 */
import Groq from 'groq-sdk';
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

type ChatMessage = Groq.Chat.ChatCompletionMessageParam;

export type GroqProviderOptions = {
  apiKey: string;
  baseURL?: string;
  name?: string;
};

export class GroqProvider implements Provider {
  readonly name: string;
  private client: Groq;

  constructor(apiKeyOrOpts: string | GroqProviderOptions) {
    if (typeof apiKeyOrOpts === 'string') {
      this.name = 'groq';
      this.client = new Groq({ apiKey: apiKeyOrOpts });
    } else {
      this.name = apiKeyOrOpts.name ?? 'groq';
      this.client = new Groq({
        apiKey: apiKeyOrOpts.apiKey,
        baseURL: apiKeyOrOpts.baseURL,
      });
    }
  }

  async proposePatch(req: PatchRequest, handlers: StreamHandlers = {}): Promise<ProviderResult> {
    const messages = buildMessages(req.blocks, req.history as ChatMessage[]);
    const targetFile = fileFromBlocks(req.blocks);

    let accumulatedArgs = '';
    let toolCallId = '';
    let toolCallName = '';
    let finishReason: string | null = null;
    let usage: Usage = { ...EMPTY_USAGE };

    try {
      const stream = await this.client.chat.completions.create(
        {
          model: req.model,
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
            {
              type: 'function',
              function: {
                name: 'propose_pair',
                description: PROPOSE_PATCH_TOOL.description,
                parameters: PROPOSE_PATCH_TOOL.input_schema,
              },
            },
          ],
          tool_choice: 'required',
          temperature: 0.1,
          stream: true,
        },
        { signal: req.signal },
      );

      for await (const chunk of stream) {
        const choice = chunk.choices[0];
        if (!choice) continue;

        if (choice.delta?.content) {
          handlers.onDelta?.(choice.delta.content);
        }
        if (choice.delta?.tool_calls) {
          for (const tc of choice.delta.tool_calls) {
            if (tc.id) toolCallId = tc.id;
            if (tc.function?.name) toolCallName = tc.function.name;
            if (tc.function?.arguments) accumulatedArgs += tc.function.arguments;
          }
        }
        if (choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if ((chunk as any).usage) {
          const u = (chunk as any).usage;
          usage = {
            inputTokens: u.prompt_tokens ?? 0,
            outputTokens: u.completion_tokens ?? 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          };
        }
      }
    } catch (err) {
      throw wrapError(err, this.name);
    }

    if (finishReason === 'length') {
      throw new ProviderError('response hit token limit before completing', true);
    }

    if (!accumulatedArgs.trim()) {
      throw new ProviderError('the model returned no propose_patch call', true);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(accumulatedArgs);
    } catch (err) {
      throw new ProviderError(
        `model returned invalid JSON for propose_patch: ${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }

    const allowed = req.allowedFiles ? new Set(req.allowedFiles) : allowedFilesFromBlocks(req.blocks);
    const result = toPatch(parsed, targetFile, stripLineNumbers, allowed.size > 0 ? allowed : undefined);
    if ('error' in result) {
      throw new ProviderError(`invalid patch: ${result.error}`, true);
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

export function buildMessages(blocks: ComposedBlocks, history: ChatMessage[]): ChatMessage[] {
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

function wrapError(err: unknown, providerName: string): ProviderError {
  if (err instanceof Groq.APIError) {
    const status = err.status ?? 0;
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
    return new ProviderError(`${status || 'api'}: ${err.message}`, retryable);
  }
  if (err instanceof Groq.APIConnectionError) {
    return new ProviderError(`could not reach the ${providerName} API`, true);
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return new ProviderError('aborted', false);
  }
  return new ProviderError(err instanceof Error ? err.message : String(err), false);
}
