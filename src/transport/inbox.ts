import type { MqttClientHandle } from './connection.js';
import type { TaskNotification } from '../types.js';

export type InboxHandler = (
  notification: TaskNotification,
  packet: { properties?: Record<string, unknown> },
) => Promise<void>;

export type InboxLogger = {
  info: (msg: string, data?: Record<string, unknown>) => void;
  warn: (msg: string, data?: Record<string, unknown>) => void;
  error: (msg: string, data?: Record<string, unknown>) => void;
};

const MAX_CONSECUTIVE_ERRORS = 10;

/**
 * Subscribe to an agent's inbox. Messages are processed sequentially
 * (one at a time) to protect handlers from concurrent invocation.
 *
 * Error handling:
 * - Malformed messages are logged and dropped (no exception propagation).
 * - Handler errors are counted; after 10 consecutive failures a critical
 *   log is emitted (but the subscription keeps going — the alternative
 *   is dying silently, which is worse).
 */
export async function listenForTasks(args: {
  client: MqttClientHandle;
  topic: string;
  agentName: string;
  handler: InboxHandler;
  logger: InboxLogger;
}): Promise<void> {
  const { client, topic, agentName, handler, logger } = args;

  let processing = false;
  const queue: Array<{
    notification: TaskNotification;
    packet: { properties?: Record<string, unknown> };
  }> = [];
  let consecutiveErrors = 0;

  async function processNext(): Promise<void> {
    if (processing || queue.length === 0) return;
    processing = true;

    const next = queue.shift()!;

    try {
      await handler(next.notification, next.packet);
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors += 1;
      logger.error('Inbox handler error', {
        error: String(err),
        task_id: next.notification.task_id,
        consecutiveErrors,
      });
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        logger.error('CRITICAL: max consecutive inbox handler errors', {
          agent: agentName,
          count: consecutiveErrors,
        });
      }
    }

    processing = false;
    processNext();
  }

  await client.subscribe(topic, {
    qos: 1,
    callback: (
      _msgTopic: string,
      msgPayload: Buffer,
      packet: { properties?: Record<string, unknown> },
    ) => {
      let notification: TaskNotification;
      try {
        const parsed = JSON.parse(msgPayload.toString());
        if (!parsed?.task_id || typeof parsed.task_id !== 'string') {
          logger.error('Inbox notification missing task_id', {
            topic,
            payload: parsed,
          });
          return;
        }
        notification = { task_id: parsed.task_id };
      } catch (err) {
        logger.error('Failed to parse inbox notification', {
          error: String(err),
          topic,
        });
        return;
      }

      logger.info('Inbox notification received', {
        task_id: notification.task_id,
      });
      queue.push({ notification, packet: packet ?? {} });
      processNext();
    },
  });

  logger.info(`Listening on ${topic}`);
}
