/**
 * @cloudsignal/agent — A2A over MQTT reference implementation
 *
 * See SPEC.md for the draft wire protocol.
 */

export { Agent } from './agent.js';
export type {
  AgentLogger,
  AgentOptions,
  DelegateOpts,
  RequestOpts,
} from './agent.js';

export { Task } from './task.js';

export { InMemoryPersistence } from './persistence.js';
export type { Persistence } from './persistence.js';

export { buildTopics, normalizeNamespace } from './topics.js';
export type { Topics } from './topics.js';

export type {
  AgentCard,
  TaskRecord,
  NewTask,
  MessageRecord,
  NewMessage,
  TaskStatus,
  MessageRole,
  TaskNotification,
  TaskResultNotification,
} from './types.js';

export const VERSION = '0.1.0';
