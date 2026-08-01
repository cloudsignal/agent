/**
 * Core types for @cloudsignal/agent.
 * These form the wire protocol and persistence contracts.
 */

// ============================================================================
// Task lifecycle
// ============================================================================

export type TaskStatus =
  | 'waiting_approval'  // Created with requires_approval=true, not yet released
  | 'pending'           // Ready to execute (MQTT notification published)
  | 'executing'         // Target agent is working on it
  | 'completed'         // Target agent finished successfully
  | 'failed';           // Target agent failed or errored

export type MessageRole = 'user' | 'agent' | 'system';

// ============================================================================
// Task record (persisted)
// ============================================================================

export interface TaskRecord {
  task_id: string;
  from_agent: string;
  to_agent: string;
  type: string;
  title: string;
  priority: number;
  status: TaskStatus;
  requires_approval: boolean;
  parent_task_id?: string | null;
  metadata?: unknown;
  created_at: string;
  updated_at?: string;
  approved_at?: string | null;
  approved_by?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  result_data?: unknown;
}

export interface NewTask {
  task_id?: string;
  from_agent: string;
  to_agent: string;
  type: string;
  title: string;
  priority?: number;
  status?: TaskStatus;
  requires_approval?: boolean;
  parent_task_id?: string | null;
  metadata?: unknown;
}

// ============================================================================
// Message record
// ============================================================================

export interface MessageRecord {
  id: string;
  task_id: string;
  from_agent: string;
  role: MessageRole;
  content: string;
  metadata?: unknown;
  created_at: string;
}

export interface NewMessage {
  task_id: string;
  from_agent: string;
  role: MessageRole;
  content: string;
  metadata?: unknown;
}

// ============================================================================
// Agent Card (retained, discovery)
// ============================================================================

export interface AgentCard {
  version: '1';
  name: string;
  namespace: string;
  capabilities: readonly string[];
  version_info?: { sdk: string; app?: string };
  endpoints: {
    inbox: string;
    results: string;
    status: string;
  };
  status: 'online' | 'offline';
  last_seen: string;
}

// ============================================================================
// MQTT envelopes
// ============================================================================

export interface TaskNotification {
  task_id: string;
}

export interface TaskResultNotification {
  task_id: string;
  status: 'completed' | 'failed';
  result?: string;
}
