/**
 * The topology registry (M4).
 *
 * The four intervention topologies of the AI social worker, in one place:
 *
 *   direct-1on1   — the client and the social worker alone.
 *   middleman     — the candidate goes through the social worker first.
 *   family-channel — a relative takes part; the client space stays private.
 *   peer-avatar   — a virtual peer of the client's own age takes part.
 *
 * The registry exists so that the orchestrator, the demos and the tests all
 * build the same set — a topology that is only reachable in one place is a
 * topology that is never exercised.
 */

import type { KnowledgeIndex } from '../knowledge-index.js';
import type { ClientSchema } from '../session/client-schema.js';
import type { LlmAdapter } from '../session/llm-adapter.js';
import type { Extractor } from '../session/understanding/index.js';
import type { ConsentManager } from './consent-manager.js';
import { DirectOneOnOne } from './topologies/direct-1on1.js';
import { FamilyChannel } from './topologies/family-channel.js';
import { Middleman } from './topologies/middleman.js';
import { PeerAvatar } from './topologies/peer-avatar.js';
import type { Topology } from './topologies/types.js';

/** The ids of the four topologies. */
export const TOPOLOGY_IDS = [
  'direct-1on1',
  'middleman',
  'family-channel',
  'peer-avatar',
] as const;

/** The id of a topology. */
export type TopologyId = (typeof TOPOLOGY_IDS)[number];

/** Options of the registry. */
export interface TopologyRegistryOptions {
  /** The client of the case. */
  clientId: string;
  /** The client record. */
  schema: ClientSchema;
  /** The consent manager — the middleman and the family channel read it. */
  consent: ConsentManager;
  /** Whether the client is a minor (eth-minors). */
  minor?: boolean;
  /** The knowledge index of the peer-avatar topology. */
  index?: KnowledgeIndex;
  /** The adapter of the peer-avatar topology. */
  adapter?: LlmAdapter;
  /** The extractor used by the dual insurance of the topologies. */
  extractor?: Extractor;
}

/**
 * Build the four topologies.
 *
 * The middleman is created with the consent it needs — it checks the
 * consent itself, so the registry may not open it by default.
 */
export function createTopologies(options: TopologyRegistryOptions): Topology[] {
  const familyChannel = new FamilyChannel({
    clientId: options.clientId,
    schema: options.schema,
    consent: options.consent,
    ...(options.minor !== undefined ? { minor: options.minor } : {}),
  });

  const peerAvatar = options.adapter
    ? new PeerAvatar({
        clientId: options.clientId,
        schema: options.schema,
        adapter: options.adapter,
        ...(options.index ? { index: options.index } : {}),
        ...(options.extractor ? { extractor: options.extractor } : {}),
      })
    : undefined;

  const topologies: Topology[] = [
    new DirectOneOnOne(),
    // The middleman checks its consent on every routing — a withdrawn
    // consent stops it at once, not only at the moment it was built.
    new Middleman({
      consent: options.consent,
      clientId: options.clientId,
      ...(options.extractor ? { extractor: options.extractor } : {}),
    }),
    familyChannel,
  ];
  if (peerAvatar) topologies.push(peerAvatar);
  return topologies;
}
