// The semantic service of the server: the settings from the environment, the model loaded on demand.
import type { Database, Logger } from '@plimail/core';
import { semanticConfig } from './config.ts';
import { OnnxEmbedder } from './embedder.ts';
import { SemanticService } from './service.ts';

export { semanticConfig } from './config.ts';
export { SemanticService } from './service.ts';

export function createSemantic(o: {
  db: Database;
  log: Logger;
  env: Record<string, string | undefined>;
  /** True for an account whose bodies the body indexer will not fill: its messages are embedded from the snippet. */
  bodyIndexOff: (accountId: string) => boolean;
  bodyIndexDone: (accountId: string) => boolean;
  busy: (accountId: string) => boolean;
}): SemanticService {
  const cfg = semanticConfig(o.env);
  return new SemanticService({
    db: o.db,
    log: o.log,
    cfg,
    // each service has its own model; the file check and the runtime start happen at the first use
    load: async () => new OnnxEmbedder(cfg),
    bodyIndexOff: o.bodyIndexOff,
    bodyIndexDone: o.bodyIndexDone,
    busy: o.busy,
  });
}
