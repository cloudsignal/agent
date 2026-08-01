import type {
  TaskRecord,
  MessageRecord,
  MessageRole,
  TaskResultNotification,
} from './types.js';
import type { Persistence } from './persistence.js';
import type { MqttClientHandle } from './transport/connection.js';
import type { Topics } from './topics.js';

export interface TaskExecutionContext {
  selfAgentName: string;
  persistence: Persistence;
  client: MqttClientHandle;
  topics: Topics;
  logger: {
    info: (msg: string, data?: Record<string, unknown>) => void;
    error: (msg: string, data?: Record<string, unknown>) => void;
  };
}

/**
 * Task handle exposed to onTask handlers. Wraps a persisted task record
 * with action methods that transition status and route results.
 */
export class Task {
  readonly task_id: string;
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly title: string;
  readonly priority: number;
  readonly metadata: unknown;
  readonly messages: readonly MessageRecord[];
  readonly parentTaskId: string | null;

  private record: TaskRecord;
  private ctx: TaskExecutionContext;
  private completed = false;

  constructor(record: TaskRecord, messages: readonly MessageRecord[], ctx: TaskExecutionContext) {
    this.task_id = record.task_id;
    this.from = record.from_agent;
    this.to = record.to_agent;
    this.type = record.type;
    this.title = record.title;
    this.priority = record.priority;
    this.metadata = record.metadata;
    this.messages = messages;
    this.parentTaskId = record.parent_task_id ?? null;
    this.record = record;
    this.ctx = ctx;
  }

  async appendMessage(opts: {
    content: string;
    role?: Exclude<MessageRole, 'user'>;
    metadata?: unknown;
  }): Promise<MessageRecord> {
    return this.ctx.persistence.appendMessage({
      task_id: this.task_id,
      from_agent: this.ctx.selfAgentName,
      role: opts.role ?? 'agent',
      content: opts.content,
      metadata: opts.metadata,
    });
  }

  async complete(
    result: string,
    metadata?: unknown,
  ): Promise<void> {
    if (this.completed) {
      this.ctx.logger.error('Task.complete called twice', {
        task_id: this.task_id,
      });
      return;
    }
    this.completed = true;
    await this.finish('completed', result, metadata);
  }

  async fail(reason: string): Promise<void> {
    if (this.completed) {
      this.ctx.logger.error('Task.fail called after completion', {
        task_id: this.task_id,
      });
      return;
    }
    this.completed = true;
    await this.finish('failed', reason);
  }

  private async finish(
    status: 'completed' | 'failed',
    result: string,
    metadata?: unknown,
  ): Promise<void> {
    // Append the agent's response as the final message
    await this.ctx.persistence.appendMessage({
      task_id: this.task_id,
      from_agent: this.ctx.selfAgentName,
      role: 'agent',
      content: result,
      metadata,
    });

    // Update task row
    const updated = await this.ctx.persistence.updateTask(this.task_id, {
      status,
      completed_at: new Date().toISOString(),
      result_data: metadata,
    });

    const payload: TaskResultNotification = {
      task_id: this.task_id,
      status,
      result,
    };

    // Per-task topic (correlationData request/response use case)
    try {
      await this.ctx.client.transmit(
        this.ctx.topics.taskResult(this.task_id),
        JSON.stringify(payload),
        { qos: 1, retain: false },
      );
    } catch (err) {
      this.ctx.logger.error('task.complete: per-task publish failed', {
        task_id: this.task_id,
        error: String(err),
      });
    }

    // Source agent results inbox (async callback pattern)
    const sourceAgent = updated?.from_agent ?? this.from;
    if (sourceAgent) {
      try {
        await this.ctx.client.transmit(
          this.ctx.topics.results(sourceAgent),
          JSON.stringify(payload),
          { qos: 1, retain: false },
        );
      } catch (err) {
        this.ctx.logger.error('task.complete: results-inbox publish failed', {
          task_id: this.task_id,
          source: sourceAgent,
          error: String(err),
        });
      }
    }

    this.ctx.logger.info('Task finished', {
      task_id: this.task_id,
      status,
    });
  }
}
