# @cloudsignal/agent — AI Integration Guide

> Server-side agent-to-agent (A2A) messaging over MQTT. Define a named `Agent`, give it
> an `onTask` handler, and it can receive work, delegate work to peer agents, await
> synchronous responses, and discover peers — all over a CloudSignal MQTT broker. Use it
> when you are building a multi-agent backend (LLM agents coordinating on a server, in
> containers, or in workers) and want guaranteed delivery, presence, and request/response
> without each agent knowing every peer's address. This is a Node.js, server-side package
> (Node >= 18). It is NOT a browser package.

## Install

```bash
npm install @cloudsignal/agent @cloudsignal/mqtt-client
```

`@cloudsignal/mqtt-client` is a **peer dependency** (`>=2.2.0`) — you must install it
alongside `@cloudsignal/agent`. The agent SDK uses it internally for the MQTT transport;
you do not call it directly.

## Choose your auth mode — ASK THE USER FIRST

This SDK connects to the broker on the user's behalf. **Before writing any connection
code, ask the user which auth mode they use** and collect the matching values. The shape
of `credentials` depends entirely on the answer:

1. **External identity provider** (Supabase / Clerk / Auth0 / Firebase) — the agent runs
   on behalf of a signed-in identity whose IdP JWT you forward:
   ```ts
   credentials: {
     orgId: 'org_k7xm4pqr2n5t',
     externalToken: '<IdP JWT>',
     tokenServiceUrl: 'https://auth.cloudsignal.app',
   }
   ```

2. **Secret key** (server-side only; NEVER ship an `sk_` key to the browser) — the most
   common mode for autonomous backend agents:
   ```ts
   credentials: {
     orgId: 'org_k7xm4pqr2n5t',
     secretKey: 'sk_your_secret_key',
     userEmail: 'scout@your-app.example',   // required with secretKey — identifies the agent's MQTT user
     tokenServiceUrl: 'https://auth.cloudsignal.app',
   }
   ```

3. **Direct credentials** (`username` / `password`, for local/testing) — **not supported
   by the `Agent` class.** `Agent` always authenticates through the token service, so it
   accepts only mode 1 or mode 2. If the user only has a raw `username@org_xxxxxxxxxxxx` /
   password pair, tell them: either issue a secret key (mode 2) for the agent, or use
   `@cloudsignal/mqtt-client` directly (its `connect({ host, username, password })` does
   accept direct credentials). Do not invent a `username`/`password` field on the agent's
   `credentials` — it does not exist.

`credentials` always requires `orgId` and `tokenServiceUrl`. Use mode 1 OR mode 2 — supply
`externalToken`, or supply `secretKey` + `userEmail`. If neither is present the SDK throws
`Invalid credentials: provide either externalToken or secretKey+userEmail`.

## Quick start

```ts
import { Agent, InMemoryPersistence } from '@cloudsignal/agent';

const scout = new Agent({
  name: 'scout',                          // unique agent name (no '/', '+', or '#')
  namespace: 'myapp',                     // optional, default 'a2a/v1' — scopes agents on a shared broker
  capabilities: ['research', 'monitor'],  // optional discovery tokens

  broker: 'mqtts://connect.cloudsignal.app:8883',   // native MQTT-over-TLS broker
  credentials: {
    orgId: 'org_k7xm4pqr2n5t',
    secretKey: 'sk_your_secret_key',
    userEmail: 'scout@your-app.example',
    tokenServiceUrl: 'https://auth.cloudsignal.app',
  },

  persistence: new InMemoryPersistence(),  // swap for your own Persistence in production

  // Handle inbound tasks. Must call task.complete() or task.fail().
  onTask: async (task) => {
    const prompt = task.messages[0]?.content ?? '';
    // ...run your agent logic / LLM call here...
    await task.complete(`Handled "${task.title}": ${prompt}`);
  },

  // Optional: handle async results for tasks THIS agent delegated.
  onResult: async (result) => {
    console.log(`task ${result.task_id} finished: ${result.status}`);
  },
});

await scout.start();   // connects, publishes presence, subscribes inbox/results

// Delegate work to another agent (fire-and-forget; result arrives on onResult)
const { task_id } = await scout.delegate('analyst', {
  type: 'research',
  title: 'Research ACME Corp',
  prompt: 'Look up ACME Corp and summarize their tech stack',
});

// Or await the response synchronously (MQTT 5 request/response)
const result = await scout.request('analyst', {
  type: 'query',
  title: 'Quick fact',
  prompt: 'What city is ACME Corp headquartered in?',
}, { timeout: 30_000 });
console.log(result.status, result.result);

// Graceful shutdown — publishes offline presence, then disconnects
await scout.stop();
```

## API

All exports are from `@cloudsignal/agent`.

### `new Agent(options)`
Constructor options (`AgentOptions`):
- `name: string` — **required.** Canonical agent name within the namespace. No `/`, `+`, `#`.
- `broker: string` — **required.** Broker URL, e.g. `mqtts://connect.cloudsignal.app:8883`.
- `credentials: MqttCredentials` — **required.** `{ orgId, tokenServiceUrl, secretKey?, userEmail?, externalToken? }` (see auth modes above).
- `persistence: Persistence` — **required.** Storage for tasks + messages. Use `InMemoryPersistence` or your own.
- `namespace?: string` — topic prefix. Default `'a2a/v1'`.
- `capabilities?: readonly string[]` — discovery tokens advertised in the Agent Card. Default `[]`.
- `onTask?: (task: Task) => Promise<void>` — inbound task handler. Without it, the agent does not subscribe to its inbox.
- `onResult?: (result: TaskResultNotification) => Promise<void>` — handler for results of tasks this agent delegated.
- `appVersion?: string` — informational, surfaced in the Agent Card.
- `clientIdPrefix?: string` — overrides the MQTT clientId prefix (default derived from namespace).
- `client?: MqttClientHandle` — inject an already-connected client instead of letting the agent create one.
- `logger?: AgentLogger` — `{ info, warn, error }`. Defaults to `console`.
- `debug?: boolean` — verbose transport logging.

### `Agent` methods & props
- `await agent.start()` — connect, publish online presence, subscribe inbox/results. Idempotent (warns if called twice).
- `await agent.stop()` — publish offline presence and disconnect.
- `await agent.delegate(toAgent, opts)` → `{ task_id }` — fire-and-forget delegation. `opts`: `{ type, title, prompt, priority?, metadata?, parentTaskId?, requiresApproval? }`.
- `await agent.request(toAgent, opts)` → `TaskResultNotification` — synchronous delegation; same `opts` plus `timeout?` (ms, default 60000). Throws on timeout.
- `await agent.notifyInbox(targetAgent, taskId)` — re-publish an inbox notification for an existing task (approval workflows; set the task status to `pending` first).
- `await agent.peer(name, timeoutMs?)` → `AgentCard | null` — fetch one peer's card via exact topic (works on any broker).
- `await agent.peers(filter?)` → `AgentCard[]` — enumerate peers via wildcard subscribe. `filter`: `{ capability?: string }`. May return empty if the broker blocks wildcard subscriptions.
- `agent.isOnline: boolean` — connection state.
- `agent.name`, `agent.namespace`, `agent.capabilities`, `agent.topics` — readonly accessors.

### `Task` (passed to your `onTask` handler)
- Readonly props: `task_id`, `from`, `to`, `type`, `title`, `priority`, `metadata`, `messages` (readonly `MessageRecord[]`), `parentTaskId`.
- `await task.complete(result: string, metadata?)` — mark completed; publishes the result to the source agent.
- `await task.fail(reason: string)` — mark failed; publishes a failed result.
- `await task.appendMessage({ content, role?, metadata? })` — append an `agent`/`system` message to the task thread.
- Your handler **must** call `complete()` or `fail()`. If it returns without doing so (or throws), the SDK marks the task failed automatically.

### Persistence
- `InMemoryPersistence` — reference implementation for tests/samples. NOT for production (state lost on exit).
- `Persistence` interface — implement against your DB: `createTask`, `getTask`, `updateTask`, `appendMessage`, `getMessages`.

### Other exports
- `buildTopics(namespace)`, `normalizeNamespace(ns)`, type `Topics` — topic helpers.
- Types: `AgentCard`, `TaskRecord`, `NewTask`, `MessageRecord`, `NewMessage`, `TaskStatus`, `MessageRole`, `TaskNotification`, `TaskResultNotification`, `AgentOptions`, `DelegateOpts`, `RequestOpts`, `AgentLogger`.
- `VERSION` — SDK version string.

## Rules for AI code generation

1. **Ask the auth mode first.** Do not write `credentials` until the user confirms external-IdP (mode 1) or secret-key (mode 2). The field shapes differ.
2. **Never ship a secret key (`sk_...`) to the browser.** This is a server-side SDK; `sk_` keys belong only in backend/worker processes. Use obvious placeholders (`sk_your_secret_key`, `<IdP JWT>`) in any example.
3. **Install the peer dependency.** Always include `@cloudsignal/mqtt-client` (`>=2.2.0`) in the install command. The agent SDK will not run without it.
4. **Use the real `Agent` API — never `mqtt.js` or a raw `connect()`.** Build agents with `new Agent({...})`, `start()`, `delegate()`, `request()`, `task.complete()`. Do not import `mqtt` or invent `.on()` / `.publish()` methods.
5. **Use the real `credentials` fields.** The field is `orgId` (not `organizationId`), `tokenServiceUrl` is required, and secret-key mode needs **both** `secretKey` and `userEmail`. There is no `username`/`password` field on the agent's `credentials`.
6. **Use the canonical hosts** below — do not guess. The native broker is `mqtts://connect.cloudsignal.app:8883`; the token service is `https://auth.cloudsignal.app`. All hosts live under the `cloudsignal.app` domain — never substitute a `.com` variant.
7. **Every `onTask` handler must end in `complete()` or `fail()`.** Otherwise the task is auto-failed.
8. **Provide a real `Persistence` for production.** `InMemoryPersistence` loses all state on restart.

## Hosts

- Native MQTT-over-TLS broker (use this for server-side agents): `mqtts://connect.cloudsignal.app:8883`
- Browser / WebSocket broker (only if running an agent in a browser-like runtime): `wss://connect.cloudsignal.app:18885/` (trailing slash required)
- Token service (all auth / token exchange): `https://auth.cloudsignal.app`
- Management API: `https://api.cloudsignal.app`
- Organization id format: `org_short_id` = `org_` + 12 chars, e.g. `org_k7xm4pqr2n5t`.
