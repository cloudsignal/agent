# A2A over MQTT — Draft Protocol Specification

**Status:** DRAFT — v0.1
**Date:** 2026-04-20
**Editor:** CloudSignal

This document specifies a protocol for agent-to-agent (A2A) communication
using MQTT 5 as the transport. It defines topic structure, message
envelopes, agent discovery, task lifecycle, and security considerations.

## 1. Scope

AI agent systems need to delegate work, request responses, and discover
peers. Existing transports like HTTP require each agent to know every
peer's address and maintain custom retry/offline logic.

MQTT provides what agent systems actually need: guaranteed delivery (QoS),
offline recovery (retained messages, persistent sessions), presence
(LWT), broker-level authorization (ACLs), and native request/response
via MQTT 5 correlationData. This protocol formalizes how to use these
primitives for A2A communication.

## 2. Terminology

- **Agent** — a named process that can receive tasks and delegate tasks.
- **Peer** — another Agent, viewed from the perspective of this Agent.
- **Task** — a stateful unit of work with a unique ID and lifecycle.
- **Message** — one turn in a task's conversation thread.
- **Agent Card** — retained metadata document describing an Agent's capabilities and endpoints.
- **Namespace** — a topic prefix scoping a set of Agents (default: `a2a/v1`).

## 3. Topic Structure

All topics are prefixed by a namespace. Default: `a2a/v1`. Callers may use
application-specific namespaces on shared brokers (e.g. `gtm`, `factory/floor-3`).

| Topic | QoS | Retained | Purpose |
|-------|-----|----------|---------|
| `{ns}/agents/{name}/card` | 1 | Yes | Agent Card (discovery metadata). LWT replaces with offline card on unclean disconnect. |
| `{ns}/agents/{name}/status` | 1 | Yes | Lightweight online/offline status. LWT-aware. |
| `{ns}/tasks/{name}/inbox` | 1 | No | Inbound task notifications (envelope: `{ task_id }`). |
| `{ns}/tasks/{name}/results` | 1 | No | Inbound result notifications for tasks this agent delegated. |
| `{ns}/tasks/{task_id}/result` | 1 | No | Per-task result (MQTT 5 correlationData request/response). |

Agent names MUST NOT contain `/` or `+` or `#`.

## 4. Agent Card

Published to `{ns}/agents/{name}/card` as a retained message. Schema:

```json
{
  "version": "1",
  "name": "scout",
  "namespace": "gtm",
  "capabilities": ["scan", "research"],
  "version_info": { "sdk": "0.1.0", "app": "1.0.0" },
  "endpoints": {
    "inbox": "gtm/tasks/scout/inbox",
    "results": "gtm/tasks/scout/results",
    "status": "gtm/agents/scout/status"
  },
  "status": "online",
  "last_seen": "2026-04-20T12:34:56.789Z"
}
```

### Fields

- `version` — Agent Card schema version. v0.1 uses `"1"`.
- `name` — Agent's canonical name within the namespace.
- `namespace` — Redundant with topic path but useful for subscribers that flatten wildcards.
- `capabilities` — Array of string tokens describing what the agent does. Used by `peers({ capability })` filters.
- `version_info.sdk` — SDK version (informational).
- `version_info.app` — Application version (informational, optional).
- `endpoints` — Pre-computed topic paths for convenience.
- `status` — `"online"` on publish, `"offline"` on LWT or graceful disconnect.
- `last_seen` — ISO 8601 timestamp.

### LWT behaviour

Agents MUST connect with an MQTT LWT that replaces their status topic with
an offline payload on unclean disconnect. Agents SHOULD also retain a
card-based LWT, but implementations may use status-only for simplicity
when broker payload size is constrained.

## 5. Task lifecycle

### States

```
waiting_approval -> pending -> executing -> completed
                                        \
                                         -> failed
```

- `waiting_approval` — task row exists but no inbox notification published yet. Awaiting human or system approval.
- `pending` — approved; inbox notification has been published.
- `executing` — target agent has received the notification and started work.
- `completed` — target agent finished successfully.
- `failed` — target agent errored or was unable to complete.

### Transitions

| From | To | Trigger | Side effects |
|------|----|---------|--------------|
| — | `waiting_approval` | `createTask({ requires_approval: true })` | No MQTT publish |
| — | `pending` | `createTask({ requires_approval: false })` | Publish to `{ns}/tasks/{to}/inbox` |
| `waiting_approval` | `pending` | `approveTask()` | Publish to `{ns}/tasks/{to}/inbox` |
| `pending` | `executing` | Target receives inbox notification | Update row |
| `executing` | `completed` | Handler calls `task.complete(result)` | Append agent message, publish to `{ns}/tasks/{task_id}/result` and `{ns}/tasks/{from}/results` |
| `executing` | `failed` | Handler calls `task.fail(reason)` or throws | Same publish pattern, `status: "failed"` |

## 6. Message envelopes

### Inbox notification (`{ns}/tasks/{name}/inbox`)

```json
{ "task_id": "uuid-v4-string" }
```

The target Agent reads the full task + message thread from its local
persistence layer using this task_id.

### Result notification (`{ns}/tasks/{name}/results` and `{ns}/tasks/{task_id}/result`)

```json
{
  "task_id": "uuid-v4-string",
  "status": "completed",
  "result": "agent's response text"
}
```

When using MQTT 5 correlationData (request/response pattern), the
`{ns}/tasks/{task_id}/result` topic is used and the publish SHOULD include
the original request's correlationData in the response properties.

## 7. Discovery

### By name (exact topic)

To check a specific peer, subscribe to `{ns}/agents/{name}/card` with
QoS 0 or 1. The retained Agent Card is delivered immediately. Unsubscribe
after receiving it.

### By capability (wildcard)

To enumerate peers, subscribe to `{ns}/agents/+/card`. Retained cards are
delivered within a short window (implementations: 1-3 seconds). Filter
the received cards by required capabilities.

NOTE: Some broker ACL implementations silently drop wildcard subscriptions
even when the ACL grammar supports wildcards. Implementations SHOULD warn
the caller when a discovery call returns zero results.

## 8. Conversation threads

Tasks carry an append-only conversation thread. Each message has a role:

- `user` — the original prompt from the source agent.
- `agent` — a response from the target agent.
- `system` — metadata (e.g. "task auto-approved", "escalated to human").

Multi-turn within a task: the source agent appends additional `user`
messages and re-publishes to the target's inbox. Implementations MAY
reject or deduplicate notifications if the target is currently processing
the same task_id.

## 9. Security model

### Identity

Each Agent connects with a unique MQTT client identity. The broker's ACL
binds this identity to specific topic permissions.

### Minimum ACL policy

For an Agent named `scout` in namespace `gtm`, the minimum ACL is:

```
PUBLISH:
  gtm/agents/scout/card
  gtm/agents/scout/status
  gtm/tasks/+/inbox
  gtm/tasks/+/result
  gtm/results (wildcard equivalent per broker)

SUBSCRIBE:
  gtm/tasks/scout/inbox
  gtm/tasks/scout/results
  gtm/agents/{target_peer}/card   (per expected peer, for exact-topic discovery)
```

### Recommended enhancement

Use broker-level topic-pattern ACLs with identity binding so agents can
only publish their own status and can only subscribe to their own inbox.
A sample ACL v2 policy (CloudSignal-compatible) is provided in the README.

## 10. MQTT Protocol Compatibility

- **MQTT 5** — Required for full feature set (correlationData, response topics, user properties, LWT with delay).
- **MQTT 3.1.1** — Supported with degraded request/response (the per-task result topic still works; correlationData must be embedded in JSON payload rather than MQTT properties).

## 11. References

- Google Agent2Agent (A2A) — https://github.com/google/agent2agent
- EMQX MQTT for AI — https://www.emqx.com/en/mqtt-for-ai
- MQTT 5 Specification — https://docs.oasis-open.org/mqtt/mqtt/v5.0/
- CloudSignal ACL v2 — (internal docs link when published)

## 12. Changelog

- **v0.1 (2026-04-20):** Initial draft. Reference implementation: `@cloudsignal/agent@0.1.0`.
