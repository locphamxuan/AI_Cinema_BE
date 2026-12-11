import { Test } from '@nestjs/testing';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { AppConfigModule } from 'src/config/config.module';
import { AiModule } from './ai.module';
import { CHAT_CLIENT, EMBEDDING_CLIENT } from './llm-client';
import { OpenAiCompatibleChatClient } from './openai-compatible-chat.client';
import { OpenAiCompatibleEmbeddingClient } from './openai-compatible-embedding.client';

function supportConfig(overrides: Partial<AppConfig['support']> = {}): AppConfig['support'] {
  return {
    aiMode: 'live',
    aiChatBaseUrl: 'https://provider.example/v1',
    aiChatApiKey: 'chat-key',
    aiChatModel: 'chat-model',
    aiChatFallbackModels: [],
    aiEmbeddingBaseUrl: undefined,
    aiEmbeddingApiKey: undefined,
    aiEmbeddingModel: 'embedding-model',
    aiEmbeddingDimensions: 768,
    aiTimeoutMs: 30000,
    aiTurnDeadlineMs: 45000,
    aiMaxOutputTokens: 800,
    aiTemperature: 0.2,
    aiMaxToolRounds: 4,
    aiHistoryMessages: 20,
    ragTopK: 6,
    ragMinScore: 0.35,
    autoCloseHours: 24,
    autoCloseSweepMs: 900000,
    dailyMessageLimit: 200,
    messageMaxChars: 4000,
    ...overrides,
  };
}

async function compileAi(support: AppConfig['support']) {
  // APP_CONFIG is global in the real app too (AppConfigModule); the override swaps its
  // env-backed factory for the fixture config so no process env is read.
  return Test.createTestingModule({
    imports: [AppConfigModule, AiModule],
  })
    .overrideProvider(APP_CONFIG)
    .useValue({ support })
    .compile();
}

describe('AiModule', () => {
  it('builds chat and embedding clients from the shared support AI config', async () => {
    const moduleRef = await compileAi(supportConfig());
    const chat = moduleRef.get<OpenAiCompatibleChatClient>(CHAT_CLIENT);
    const embedding = moduleRef.get<OpenAiCompatibleEmbeddingClient>(EMBEDDING_CLIENT);
    expect(chat).toBeInstanceOf(OpenAiCompatibleChatClient);
    expect(chat.model).toBe('chat-model');
    // No dedicated embedding credentials: falls back to the chat provider, as before the move.
    expect(embedding).toBeInstanceOf(OpenAiCompatibleEmbeddingClient);
    expect(embedding.dimensions).toBe(768);
    await moduleRef.close();
  });

  it('provides null clients when no provider credentials are configured (boot stays safe)', async () => {
    const moduleRef = await compileAi(supportConfig({ aiChatBaseUrl: undefined, aiChatApiKey: undefined }));
    expect(moduleRef.get(CHAT_CLIENT)).toBeNull();
    expect(moduleRef.get(EMBEDDING_CLIENT)).toBeNull();
    await moduleRef.close();
  });

  it('provides null clients when AI_MODE=disabled, even with credentials present', async () => {
    const moduleRef = await compileAi(supportConfig({ aiMode: 'disabled' }));
    expect(moduleRef.get(CHAT_CLIENT)).toBeNull();
    expect(moduleRef.get(EMBEDDING_CLIENT)).toBeNull();
    await moduleRef.close();
  });
});
