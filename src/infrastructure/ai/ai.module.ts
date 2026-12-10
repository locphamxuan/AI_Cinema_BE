import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { CHAT_CLIENT, EMBEDDING_CLIENT, type ChatClient } from './llm-client';
import { OpenAiCompatibleChatClient } from './openai-compatible-chat.client';
import { OpenAiCompatibleEmbeddingClient } from './openai-compatible-embedding.client';

/**
 * Shared AI provider clients (chat + embedding) for every feature module.
 * The factories keep the exact contract they had in SupportModule: with AI_MODE=disabled
 * or missing credentials the client is null, so consumers report unavailable/fall back
 * instead of failing to boot.
 */
@Module({
  providers: [
    {
      provide: CHAT_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): ChatClient | null => {
        // Disabled runs the support desk as a human inbox.
        if (config.support.aiMode !== 'live') return null;
        if (!config.support.aiChatBaseUrl || !config.support.aiChatApiKey) return null;
        return new OpenAiCompatibleChatClient({
          baseUrl: config.support.aiChatBaseUrl,
          apiKey: config.support.aiChatApiKey,
          model: config.support.aiChatModel,
          fallbackModels: config.support.aiChatFallbackModels,
          timeoutMs: config.support.aiTimeoutMs,
          temperature: config.support.aiTemperature,
          maxOutputTokens: config.support.aiMaxOutputTokens,
        });
      },
    },
    {
      provide: EMBEDDING_CLIENT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        if (config.support.aiMode === 'disabled') return null;
        const baseUrl = config.support.aiEmbeddingBaseUrl ?? config.support.aiChatBaseUrl;
        const apiKey = config.support.aiEmbeddingApiKey ?? config.support.aiChatApiKey;
        // Missing credentials leave the client null: indexing reports FAILED and retrieval falls
        // back to keyword search instead of the boot failing.
        if (!baseUrl || !apiKey) return null;
        return new OpenAiCompatibleEmbeddingClient({
          baseUrl,
          apiKey,
          model: config.support.aiEmbeddingModel,
          dimensions: config.support.aiEmbeddingDimensions,
          timeoutMs: config.support.aiTimeoutMs,
        });
      },
    },
  ],
  exports: [CHAT_CLIENT, EMBEDDING_CLIENT],
})
export class AiModule {}
