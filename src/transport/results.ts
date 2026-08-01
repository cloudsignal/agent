import type { MqttClientHandle } from './connection.js';
import type { TaskResultNotification } from '../types.js';

export type ResultsHandler = (
  result: TaskResultNotification,
) => Promise<void>;

export type ResultsLogger = {
  info: (msg: string, data?: Record<string, unknown>) => void;
  error: (msg: string, data?: Record<string, unknown>) => void;
};

/**
 * Subscribe to the results inbox for this agent. Fires when tasks
 * this agent previously delegated complete (or fail).
 *
 * Processing is NOT serialized — result handlers are expected to be
 * fast (log, forward, persist). If you need to block on results, use
 * request() instead of delegate().
 */
export async function listenForResults(args: {
  client: MqttClientHandle;
  topic: string;
  handler: ResultsHandler;
  logger: ResultsLogger;
}): Promise<void> {
  const { client, topic, handler, logger } = args;

  await client.subscribe(topic, {
    qos: 1,
    callback: (_msgTopic: string, msgPayload: Buffer) => {
      let notification: TaskResultNotification;
      try {
        const parsed = JSON.parse(msgPayload.toString());
        if (!parsed?.task_id || !parsed?.status) {
          logger.error('Results notification missing fields', {
            topic,
            payload: parsed,
          });
          return;
        }
        notification = parsed as TaskResultNotification;
      } catch (err) {
        logger.error('Failed to parse results notification', {
          error: String(err),
          topic,
        });
        return;
      }

      logger.info('Result received', {
        task_id: notification.task_id,
        status: notification.status,
      });

      Promise.resolve(handler(notification)).catch((err) => {
        logger.error('Results handler error', {
          error: String(err),
          task_id: notification.task_id,
        });
      });
    },
  });

  logger.info(`Listening for results on ${topic}`);
}
