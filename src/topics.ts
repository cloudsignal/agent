/**
 * Namespace-aware MQTT topic builder for the A2A-over-MQTT protocol.
 *
 * Default namespace: "a2a/v1". Callers can override (e.g. "gtm") to scope
 * agents into an app-specific namespace on a shared broker.
 */

export function normalizeNamespace(ns: string | undefined): string {
  const raw = ns?.trim() || 'a2a/v1';
  // Strip leading/trailing slashes — we'll control separators ourselves
  return raw.replace(/^\/+|\/+$/g, '');
}

export function buildTopics(namespace: string | undefined) {
  const ns = normalizeNamespace(namespace);
  return {
    namespace: ns,

    // Per-agent presence topics
    agentCard: (name: string) => `${ns}/agents/${name}/card`,
    agentStatus: (name: string) => `${ns}/agents/${name}/status`,
    agentCardWildcard: () => `${ns}/agents/+/card`,
    agentStatusWildcard: () => `${ns}/agents/+/status`,

    // Per-agent task topics
    inbox: (name: string) => `${ns}/tasks/${name}/inbox`,
    results: (name: string) => `${ns}/tasks/${name}/results`,

    // Per-task result topic (MQTT 5 correlationData pattern)
    taskResult: (taskId: string) => `${ns}/tasks/${taskId}/result`,
  };
}

export type Topics = ReturnType<typeof buildTopics>;
