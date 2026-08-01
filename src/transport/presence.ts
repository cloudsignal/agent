import type { AgentCard } from '../types.js';
import type { MqttClientHandle } from './connection.js';
import type { Topics } from '../topics.js';

export interface PresenceOptions {
  name: string;
  namespace: string;
  capabilities: readonly string[];
  sdkVersion: string;
  appVersion?: string;
}

/**
 * Build the Agent Card payload for this agent.
 */
export function buildAgentCard(
  opts: PresenceOptions,
  status: 'online' | 'offline',
  topics: Topics,
): AgentCard {
  return {
    version: '1',
    name: opts.name,
    namespace: opts.namespace,
    capabilities: opts.capabilities,
    version_info: { sdk: opts.sdkVersion, app: opts.appVersion },
    endpoints: {
      inbox: topics.inbox(opts.name),
      results: topics.results(opts.name),
      status: topics.agentStatus(opts.name),
    },
    status,
    last_seen: new Date().toISOString(),
  };
}

/**
 * Build the simpler status payload (used for lightweight presence subscribers).
 */
export function buildStatusPayload(
  name: string,
  status: 'online' | 'offline',
  sdkVersion: string,
) {
  return {
    status,
    agent: name,
    version: sdkVersion,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Publish retained online presence — both the Agent Card and the
 * simpler status payload.
 */
export async function publishOnline(
  client: MqttClientHandle,
  opts: PresenceOptions,
  topics: Topics,
): Promise<void> {
  const card = buildAgentCard(opts, 'online', topics);
  const status = buildStatusPayload(opts.name, 'online', opts.sdkVersion);

  await client.transmit(topics.agentCard(opts.name), JSON.stringify(card), {
    qos: 1,
    retain: true,
  });
  await client.transmit(
    topics.agentStatus(opts.name),
    JSON.stringify(status),
    { qos: 1, retain: true },
  );
}

/**
 * Publish retained offline presence. Called on graceful shutdown before
 * disconnect. LWT covers unclean shutdowns.
 */
export async function publishOffline(
  client: MqttClientHandle,
  opts: PresenceOptions,
  topics: Topics,
): Promise<void> {
  const card = buildAgentCard(opts, 'offline', topics);
  const status = buildStatusPayload(opts.name, 'offline', opts.sdkVersion);

  await client.transmit(topics.agentCard(opts.name), JSON.stringify(card), {
    qos: 1,
    retain: true,
  });
  await client.transmit(
    topics.agentStatus(opts.name),
    JSON.stringify(status),
    { qos: 1, retain: true },
  );
}

/**
 * Build the LWT config to pass to connectWithToken. The broker publishes
 * this if the TCP session drops uncleanly.
 */
export function buildWill(
  opts: PresenceOptions,
  topics: Topics,
): { topic: string; message: string; qos: 1; retain: true } {
  const offlineStatus = buildStatusPayload(opts.name, 'offline', opts.sdkVersion);
  return {
    topic: topics.agentStatus(opts.name),
    message: JSON.stringify(offlineStatus),
    qos: 1,
    retain: true,
  };
}
