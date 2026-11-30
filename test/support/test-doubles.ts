import { Injectable } from '@nestjs/common';
import type { TestingModuleBuilder } from '@nestjs/testing';
import { EMBEDDING_CLIENT } from 'src/infrastructure/ai/llm-client';
import { MediaProcessor } from 'src/infrastructure/media/media-processor';
import {
  SupportAgentService,
  type SupportAgentReply,
  type SupportAgentTurn,
} from 'src/modules/support/ai/support-agent.service';
import { FakeMediaProcessor } from './fake-media-processor';
import { HashingEmbeddingClient } from './hashing-embedding.client';
import { mockReply } from './mock-agent';

/** The e2e assistant: the live agent's checks, with canned answers instead of a model call. */
@Injectable()
class CannedSupportAgent extends SupportAgentService {
  override async reply(turn: SupportAgentTurn): Promise<SupportAgentReply> {
    // AI_MODE=disabled keeps refusing like the real service; otherwise answer offline.
    if (!this.enabled) return super.reply(turn);
    return mockReply(turn, this.intent.route(turn.message), Date.now());
  }
}

/**
 * Swaps what the e2e suites cannot run for offline stand-ins: FFmpeg, the AI model and its embeddings. The
 * production code keeps no mock mode of its own.
 */
export function withTestDoubles(builder: TestingModuleBuilder): TestingModuleBuilder {
  const aiOn = process.env.AI_MODE !== 'disabled';
  return builder
    .overrideProvider(MediaProcessor)
    .useValue(new FakeMediaProcessor())
    .overrideProvider(EMBEDDING_CLIENT)
    .useValue(aiOn ? new HashingEmbeddingClient(Number(process.env.AI_EMBEDDING_DIMENSIONS) || 768) : null)
    .overrideProvider(SupportAgentService)
    .useClass(CannedSupportAgent);
}
