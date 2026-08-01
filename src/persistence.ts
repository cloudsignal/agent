import { randomUUID } from 'node:crypto';
import type {
  TaskRecord,
  NewTask,
  MessageRecord,
  NewMessage,
  TaskStatus,
} from './types.js';

/**
 * Storage contract for tasks and conversation messages.
 *
 * The SDK ships the interface and a simple InMemoryPersistence for tests.
 * Production users write their own implementation (Supabase, Postgres,
 * Mongo, etc.) — the SDK does not prescribe a backend.
 */
export interface Persistence {
  createTask(input: NewTask): Promise<TaskRecord>;
  getTask(task_id: string): Promise<TaskRecord | null>;
  updateTask(
    task_id: string,
    updates: Partial<
      Pick<
        TaskRecord,
        | 'status'
        | 'started_at'
        | 'completed_at'
        | 'approved_at'
        | 'approved_by'
        | 'result_data'
      >
    >,
  ): Promise<TaskRecord | null>;
  appendMessage(input: NewMessage): Promise<MessageRecord>;
  getMessages(task_id: string): Promise<MessageRecord[]>;
}

/**
 * In-memory reference implementation — useful for tests, samples, and
 * agents that don't care about persistence across restarts.
 *
 * NOT suitable for production: state is lost on process exit, no RLS,
 * no concurrent access safety.
 */
export class InMemoryPersistence implements Persistence {
  private tasks = new Map<string, TaskRecord>();
  private messages = new Map<string, MessageRecord[]>();

  async createTask(input: NewTask): Promise<TaskRecord> {
    const now = new Date().toISOString();
    const task: TaskRecord = {
      task_id: input.task_id ?? randomUUID(),
      from_agent: input.from_agent,
      to_agent: input.to_agent,
      type: input.type,
      title: input.title,
      priority: input.priority ?? 5,
      status: input.status ?? 'pending',
      requires_approval: input.requires_approval ?? false,
      parent_task_id: input.parent_task_id ?? null,
      metadata: input.metadata,
      created_at: now,
      updated_at: now,
    };
    this.tasks.set(task.task_id, task);
    return task;
  }

  async getTask(task_id: string): Promise<TaskRecord | null> {
    return this.tasks.get(task_id) ?? null;
  }

  async updateTask(
    task_id: string,
    updates: Partial<TaskRecord>,
  ): Promise<TaskRecord | null> {
    const existing = this.tasks.get(task_id);
    if (!existing) return null;
    const merged: TaskRecord = {
      ...existing,
      ...updates,
      updated_at: new Date().toISOString(),
    };
    this.tasks.set(task_id, merged);
    return merged;
  }

  async appendMessage(input: NewMessage): Promise<MessageRecord> {
    const message: MessageRecord = {
      id: randomUUID(),
      task_id: input.task_id,
      from_agent: input.from_agent,
      role: input.role,
      content: input.content,
      metadata: input.metadata,
      created_at: new Date().toISOString(),
    };
    const list = this.messages.get(input.task_id) ?? [];
    list.push(message);
    this.messages.set(input.task_id, list);
    return message;
  }

  async getMessages(task_id: string): Promise<MessageRecord[]> {
    return [...(this.messages.get(task_id) ?? [])];
  }
}

export type { TaskStatus };
