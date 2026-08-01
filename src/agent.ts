import type {
  AgentCard,
  NewTask,
  TaskResultNotification,
  TaskNotification,
} from './types.js';
import type { Persistence } from './persistence.js';
import { buildTopics, type Topics } from './topics.js';
import {
  createConnection,
  type MqttClientHandle,
  type MqttCredentials,
} from './transport/connection.js';
import {
  publishOnline,
  publishOffline,
  buildWill,
  type PresenceOptions,
} from './transport/presence.js';
import { listenForTasks } from './transport/inbox.js';
import { listenForResults } from './transport/results.js';
import { fetchPeer, fetchPeers } from './transport/discovery.js';
import { Task, type TaskExecutionContext } from './task.js';

const SDK_VERSION = '0.1.0';

export interface AgentLogger {
  info: (msg: string, data?: Record<string, unknown>) => void;
  warn: (msg: string, data?: Record<string, unknown>) => void;
  error: (msg: string, data?: Record<string, unknown>) => void;
}

export interface AgentOptions {
  name: string;
  namespace?: string;
  capabilities?: readonly string[];
  appVersion?: string;
  broker: string;
  credentials: MqttCredentials;
  client?: MqttClientHandle;
  persistence: Persistence;
  onTask?: (task: Task) => Promise<void>;
  onResult?: (result: TaskResultNotification) => Promise<void>;
  logger?: AgentLogger;
  clientIdPrefix?: string;
  debug?: boolean;
}

export interface DelegateOpts {
  type: string;
  title: string;
  prompt: string;
  priority?: number;
  metadata?: unknown;
  parentTaskId?: string;
  requiresApproval?: boolean;
}

export interface RequestOpts extends DelegateOpts {
  timeout?: number;
}

const defaultLogger: AgentLogger = {
  info: (msg, data) => console.log(`[agent] ${msg}`, data ?? ''),
  warn: (msg, data) => console.warn(`[agent] ${msg}`, data ?? ''),
  error: (msg, data) => console.error(`[agent] ${msg}`, data ?? ''),
};

export class Agent {
  readonly name: string;
  readonly namespace: string;
  readonly capabilities: readonly string[];
  readonly topics: Topics;

  private logger: AgentLogger;
  private persistence: Persistence;
  private appVersion?: string;
  private broker: string;
  private credentials: MqttCredentials;
  private externalClient: MqttClientHandle | undefined;
  private client: MqttClientHandle | null = null;
  private onTaskHandler?: (task: Task) => Promise<void>;
  private onResultHandler?: (result: TaskResultNotification) => Promise<void>;
  private clientId: string;
  private debug: boolean;
  private started = false;

  constructor(opts: AgentOptions) {
    this.name = opts.name;
    this.namespace = opts.namespace ?? 'a2a/v1';
    this.capabilities = opts.capabilities ?? [];
    this.topics = buildTopics(this.namespace);
    this.logger = opts.logger ?? defaultLogger;
    this.persistence = opts.persistence;
    this.appVersion = opts.appVersion;
    this.broker = opts.broker;
    this.credentials = opts.credentials;
    this.externalClient = opts.client;
    this.onTaskHandler = opts.onTask;
    this.onResultHandler = opts.onResult;
    const prefix = opts.clientIdPrefix ?? this.namespace.replace(/\//g, '-');
    this.clientId = `${prefix}-${this.name}`;
    this.debug = opts.debug ?? false;
  }

  /** Whether the agent is connected to MQTT. */
  get isOnline(): boolean {
    return this.client?.isConnected() ?? false;
  }

  async start(): Promise<void> {
    if (this.started) {
      this.logger.warn('Agent.start called twice — ignoring');
      return;
    }

    // Jitter to avoid thundering herd on simultaneous container startup
    const jitter = Math.floor(Math.random() * 3000);
    if (jitter > 0) {
      this.logger.info('Startup jitter', { ms: jitter });
      await new Promise((r) => setTimeout(r, jitter));
    }

    const presence = this.presenceOpts();

    if (this.externalClient) {
      this.client = this.externalClient;
    } else {
      this.client = await createConnection({
        name: this.name,
        broker: this.broker,
        clientId: this.clientId,
        credentials: this.credentials,
        will: buildWill(presence, this.topics),
        debug: this.debug,
      });
    }

    await publishOnline(this.client, presence, this.topics);

    if (this.onTaskHandler) {
      await this.setupInbox();
    }
    if (this.onResultHandler) {
      await this.setupResults();
    }

    this.started = true;
    this.logger.info('Agent started', { name: this.name, namespace: this.namespace });
  }

  async stop(): Promise<void> {
    if (!this.client) return;

    const presence = this.presenceOpts();
    try {
      await publishOffline(this.client, presence, this.topics);
    } catch (err) {
      this.logger.warn('Offline publish failed on stop', { error: String(err) });
    }

    if (!this.externalClient) {
      try {
        await this.client.disconnect();
      } catch (err) {
        this.logger.warn('MQTT disconnect failed on stop', { error: String(err) });
      }
    }

    this.client = null;
    this.started = false;
  }

  /**
   * Fire-and-forget delegation. Writes the task row, publishes the
   * inbox notification, and returns the task_id. If the delegated agent
   * completes, onResult fires (if configured).
   */
  async delegate(
    toAgent: string,
    opts: DelegateOpts,
  ): Promise<{ task_id: string }> {
    if (!this.client) throw new Error('Agent not started — call start() first');

    const requiresApproval = opts.requiresApproval === true;

    const taskInput: NewTask = {
      from_agent: this.name,
      to_agent: toAgent,
      type: opts.type,
      title: opts.title,
      priority: opts.priority,
      status: requiresApproval ? 'waiting_approval' : 'pending',
      requires_approval: requiresApproval,
      parent_task_id: opts.parentTaskId,
      metadata: opts.metadata,
    };

    const created = await this.persistence.createTask(taskInput);

    await this.persistence.appendMessage({
      task_id: created.task_id,
      from_agent: this.name,
      role: 'user',
      content: opts.prompt,
    });

    if (!requiresApproval) {
      const envelope: TaskNotification = { task_id: created.task_id };
      await this.client.transmit(
        this.topics.inbox(toAgent),
        JSON.stringify(envelope),
        { qos: 1, retain: false },
      );
    }

    return { task_id: created.task_id };
  }

  /**
   * Synchronous delegation using MQTT 5 correlationData. Awaits the
   * result and returns it. Throws on timeout.
   */
  async request(
    toAgent: string,
    opts: RequestOpts,
  ): Promise<TaskResultNotification> {
    const { task_id } = await this.delegate(toAgent, opts);
    const timeout = opts.timeout ?? 60_000;

    if (!this.client) throw new Error('Agent not connected');

    const resultTopic = this.topics.taskResult(task_id);

    return new Promise<TaskResultNotification>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.client?.unsubscribe(resultTopic).catch(() => {});
        reject(new Error(`request timed out after ${timeout}ms`));
      }, timeout);

      this.client!
        .subscribe(resultTopic, {
          qos: 1,
          callback: (_t: string, payload: Buffer) => {
            if (settled) return;
            try {
              const parsed = JSON.parse(
                payload.toString(),
              ) as TaskResultNotification;
              settled = true;
              clearTimeout(timer);
              this.client?.unsubscribe(resultTopic).catch(() => {});
              resolve(parsed);
            } catch (err) {
              settled = true;
              clearTimeout(timer);
              reject(err);
            }
          },
        })
        .catch((err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  /**
   * Re-publish the inbox notification for an existing task. Used by approval
   * workflows: the task row already exists; we just need to wake the target.
   *
   * Caller is responsible for updating the task status to 'pending' first.
   */
  async notifyInbox(targetAgent: string, taskId: string): Promise<void> {
    if (!this.client) throw new Error('Agent not started');
    const envelope: TaskNotification = { task_id: taskId };
    await this.client.transmit(
      this.topics.inbox(targetAgent),
      JSON.stringify(envelope),
      { qos: 1, retain: false },
    );
  }

  /** Fetch a specific peer's Agent Card by name (exact topic, no wildcards). */
  async peer(name: string, timeoutMs?: number): Promise<AgentCard | null> {
    if (!this.client) throw new Error('Agent not started');
    return fetchPeer({ client: this.client, topics: this.topics, name, timeoutMs });
  }

  /**
   * Fetch all peer Agent Cards. Uses wildcard subscribe — gracefully
   * returns empty if the broker silently blocks wildcards.
   */
  async peers(filter?: { capability?: string }): Promise<AgentCard[]> {
    if (!this.client) throw new Error('Agent not started');
    return fetchPeers({
      client: this.client,
      topics: this.topics,
      filter,
      logger: this.logger,
    });
  }

  // --------------------------------------------------------------------------
  // Internals
  // --------------------------------------------------------------------------

  private presenceOpts(): PresenceOptions {
    return {
      name: this.name,
      namespace: this.namespace,
      capabilities: this.capabilities,
      sdkVersion: SDK_VERSION,
      appVersion: this.appVersion,
    };
  }

  private async setupInbox(): Promise<void> {
    const topic = this.topics.inbox(this.name);
    const ctx: TaskExecutionContext = {
      selfAgentName: this.name,
      persistence: this.persistence,
      client: this.client!,
      topics: this.topics,
      logger: this.logger,
    };

    await listenForTasks({
      client: this.client!,
      topic,
      agentName: this.name,
      logger: this.logger,
      handler: async (notification, packet) => {
        void packet;
        const record = await this.persistence.getTask(notification.task_id);
        if (!record) {
          this.logger.error('Unknown task_id on inbox', {
            task_id: notification.task_id,
          });
          return;
        }

        // Guard against QoS 1 re-delivery: if a task is already terminal,
        // skip. This protects agents from re-running work after a broker
        // hiccup that causes the same envelope to arrive twice.
        if (record.status === 'completed' || record.status === 'failed') {
          this.logger.info('Skipping terminal task (likely re-delivery)', {
            task_id: notification.task_id,
            status: record.status,
          });
          return;
        }

        await this.persistence.updateTask(notification.task_id, {
          status: 'executing',
          started_at: new Date().toISOString(),
        });

        const messages = await this.persistence.getMessages(
          notification.task_id,
        );
        const task = new Task(record, messages, ctx);

        try {
          await this.onTaskHandler!(task);
        } catch (err) {
          this.logger.error('onTask handler threw', {
            task_id: notification.task_id,
            error: String(err),
          });
          try {
            await task.fail(`Handler exception: ${String(err)}`);
          } catch {
            // If fail() itself throws, we've already logged the original
          }
        }

        // If the handler never called complete() or fail(), mark it failed
        // so the caller isn't left waiting on a dead task.
        const post = await this.persistence.getTask(notification.task_id);
        if (post && post.status === 'executing') {
          this.logger.warn(
            'Task handler returned without calling complete() or fail() — marking failed',
            { task_id: notification.task_id },
          );
          await task.fail('Handler did not complete the task');
        }
      },
    });
  }

  private async setupResults(): Promise<void> {
    const topic = this.topics.results(this.name);
    await listenForResults({
      client: this.client!,
      topic,
      logger: this.logger,
      handler: async (result) => {
        await this.onResultHandler!(result);
      },
    });
  }
}

// Re-export Task for convenience
export { Task };
