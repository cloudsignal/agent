import type { AgentCard } from '../types.js';
import type { MqttClientHandle } from './connection.js';
import type { Topics } from '../topics.js';

/**
 * Discovery — read retained Agent Cards from the broker.
 *
 * v0.1 limitation: peers() requires wildcard subscribe support from the
 * broker/ACL. Brokers that silently filter wildcard subscriptions return
 * an empty result and emit a console warning. peer(name) uses exact
 * topics and always works.
 */

export async function fetchPeer(args: {
  client: MqttClientHandle;
  topics: Topics;
  name: string;
  timeoutMs?: number;
}): Promise<AgentCard | null> {
  const { client, topics, name, timeoutMs = 2000 } = args;
  const topic = topics.agentCard(name);

  return new Promise((resolve) => {
    let resolved = false;
    const timer = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      client.unsubscribe(topic).catch(() => {});
      resolve(null);
    }, timeoutMs);

    client
      .subscribe(topic, {
        qos: 0,
        callback: (_topic: string, payload: Buffer) => {
          if (resolved) return;
          resolved = true;
          clearTimeout(timer);
          client.unsubscribe(topic).catch(() => {});
          try {
            const card = JSON.parse(payload.toString()) as AgentCard;
            resolve(card);
          } catch {
            resolve(null);
          }
        },
      })
      .catch(() => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timer);
        resolve(null);
      });
  });
}

export async function fetchPeers(args: {
  client: MqttClientHandle;
  topics: Topics;
  filter?: { capability?: string };
  windowMs?: number;
  logger?: { warn: (msg: string) => void };
}): Promise<AgentCard[]> {
  const { client, topics, filter, windowMs = 2000, logger } = args;
  const wildcard = topics.agentCardWildcard();
  const found = new Map<string, AgentCard>();

  return new Promise((resolve) => {
    const finish = () => {
      client.unsubscribe(wildcard).catch(() => {});
      const all = Array.from(found.values());
      const filtered = filter?.capability
        ? all.filter((c) =>
            c.capabilities.includes(filter.capability as string),
          )
        : all;
      resolve(filtered);
    };

    const timer = setTimeout(finish, windowMs);

    client
      .subscribe(wildcard, {
        qos: 0,
        callback: (_topic: string, payload: Buffer) => {
          try {
            const card = JSON.parse(payload.toString()) as AgentCard;
            if (card.name) found.set(card.name, card);
          } catch {
            // skip malformed
          }
        },
      })
      .then(() => {
        // Wildcards may be silently blocked by broker ACLs. If after
        // windowMs nothing arrives AND we expected peers, warn.
        setTimeout(() => {
          if (found.size === 0 && logger) {
            logger.warn(
              'discovery.peers() returned zero cards — the broker may be silently blocking wildcard subscriptions. Use peer(name) for exact-topic lookups.',
            );
          }
        }, windowMs - 1);
      })
      .catch(() => {
        clearTimeout(timer);
        finish();
      });
  });
}
