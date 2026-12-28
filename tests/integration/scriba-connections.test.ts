import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closeDb,
  companionProfiles,
  documents,
  getDb,
  scribaPreferences,
  scribaTurns,
  aiUsage,
  user,
  workspaceMembers,
  workspaces,
} from "../../packages/db/src";
import {
  checkModelConnection,
  listPersonalModels,
  personalSettings,
  savePersonalSettings,
} from "../../apps/web/src/lib/scriba/personal-settings";
import {
  beginOAuth,
  finishOAuth,
  memberAccessToken,
} from "../../apps/web/src/lib/scriba/oauth";
import { deliverLocalReply } from "../../apps/web/src/lib/scriba/browser-step";
import { interfaceTools } from '../../apps/web/src/lib/scriba/interface-tools';
import { scribaActivity } from '../../apps/web/src/lib/scriba/activity';
import { personalModel } from "../../apps/web/src/lib/scriba/personal-models";
import {
  memberFilter,
  preference,
} from "../../apps/web/src/lib/scriba/preferences";
import { scribaHistory, sendToScriba } from "../../apps/web/src/lib/scriba/service";
import type { ScribaEvent } from '../../apps/web/src/lib/scriba/activity';
import { configureStorage } from '../../apps/web/src/lib/workspace-storage';
import { companionProfile, renameCompanion, configureConnect } from '../../apps/web/src/lib/scriba/companion-profile';

const db = getDb();
const me = { userId: randomUUID(), workspaceId: "" };
const other = { userId: randomUUID() };
const options = { local: false, locale: "es" };
beforeEach(async () => {
  me.workspaceId = randomUUID();
  for (const actor of [me, other])
    await db
      .insert(user)
      .values({
        id: actor.userId,
        name: "Miembro",
        email: actor.userId + "@example.test",
      })
      .onConflictDoNothing();
  await db
    .insert(workspaces)
    .values({
      id: me.workspaceId,
      name: "Prueba privada",
      createdBy: me.userId,
    });
  await db.insert(workspaceMembers).values([
    { workspaceId: me.workspaceId, userId: me.userId, role: "viewer" },
    { workspaceId: me.workspaceId, userId: other.userId, role: "admin" },
  ]);
  vi.stubEnv("AI_GATEWAY_API_KEY", "");
  vi.stubEnv("SCRIBA_SUBSCRIPTIONS_ENABLED", "true");
});
afterEach(async () => {
  await db.delete(companionProfiles).where(inArray(companionProfiles.userId, [me.userId, other.userId]));
  await db.delete(workspaces).where(eq(workspaces.id, me.workspaceId));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  for (const actor of [me, other])
    await db.delete(user).where(eq(user.id, actor.userId));
  await closeDb();
});
const input = () => ({
  requestId: randomUUID(),
  question: "¿Qué puedes leer?",
});

it('suspends saved subscriptions and blocks setup, OAuth and inference until re-enabled', async () => {
  const w = me.workspaceId;
  const { attempt } = await beginOAuth(me, 'openai', 0, 'test-session', null);
  const fetchModel = vi.fn(async () => Response.json({ data: [{ id: 'claude-test' }] }));
  vi.stubGlobal('fetch', fetchModel);
  const connection = { mode: 'subscription', provider: 'anthropic', key: 'member-test-key', model: 'claude-test' };
  const saved = await savePersonalSettings(me, w, { ...connection, revision: 0 });
  fetchModel.mockClear();
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'false');

  expect(await personalSettings(me, w)).toMatchObject({
    subscriptionsEnabled: false, oauth: { openai: false, google: false },
    active: { mode: 'off', provider: null, model: '', hasCredential: true, revision: saved.revision },
  });
  const disabled = { code: 'scriba_subscriptions_disabled', status: 403 };
  for (const provider of ['openai', 'anthropic', 'google']) {
    await expect(listPersonalModels(me, w, { mode: 'subscription', provider })).rejects.toMatchObject(disabled);
    await expect(savePersonalSettings(me, w, { ...connection, provider, revision: saved.revision }, true)).rejects.toMatchObject(disabled);
  }
  for (const provider of ['openai', 'google'] as const)
    await expect(beginOAuth(me, provider, saved.revision, 'test-session', null)).rejects.toMatchObject(disabled);
  await expect(finishOAuth(attempt, new URLSearchParams({ code: 'pending-code', client_id: 'test-client' }))).rejects.toMatchObject(disabled);
  await expect(sendToScriba(me, w, input(), options)).rejects.toMatchObject(disabled);
  await expect(checkModelConnection(me, w)).rejects.toMatchObject({ code: 'scriba_off' });
  expect(fetchModel).not.toHaveBeenCalled();

  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'true');
  expect((await personalSettings(me, w)).active).toMatchObject({ mode: 'subscription', model: 'claude-test', revision: saved.revision });
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'false');
  expect(await savePersonalSettings(me, w, { mode: 'off', revision: saved.revision })).toMatchObject({ mode: 'off', hasCredential: false });
  expect(await listPersonalModels(me, w, { mode: 'key', provider: 'anthropic', key: 'another-key' })).toEqual([{ id: 'claude-test', name: 'claude-test' }]);
});

it('requires all onboarding steps and rejects hosted inference even on a direct setup request', async () => {
  const workspace = me.workspaceId;
  await db.update(workspaceMembers).set({ role: 'admin' }).where(and(eq(workspaceMembers.userId, me.userId), eq(workspaceMembers.workspaceId, workspace)));
  await db.insert(companionProfiles).values({ userId: me.userId, setupWorkspaceId: workspace });
  const skip = { mode: 'off', revision: 0 };
  await expect(savePersonalSettings(me, workspace, skip, true)).rejects.toMatchObject({ code: 'companion_setup' });
  expect(await renameCompanion(me.userId, { name: '   ' })).toMatchObject({ name: 'Amber' });
  await expect(configureConnect(me, workspace, { provider: 'local' })).rejects.toMatchObject({ code: 'companion_setup' });
  await expect(configureConnect(me, workspace, { provider: 'local' }, 'settings')).rejects.toMatchObject({ code: 'companion_setup' });
  await expect(configureStorage(other, workspace, { kind: 'local' }, true)).rejects.toMatchObject({ status: 403 });
  await configureStorage(me, workspace, { kind: 'local' }, true);
  await expect(savePersonalSettings(me, workspace, skip, true)).rejects.toMatchObject({ code: 'companion_setup' });
  await expect(configureConnect(me, workspace, { provider: 'tailscale', origin: 'https://invalid.org' })).rejects.toMatchObject({ code: 'connect_origin' });
  const setup = await configureConnect(me, workspace, { provider: 'local' });
  await expect(savePersonalSettings(me, workspace, { mode: 'gateway', revision: 0 }, true)).rejects.toMatchObject({ code: 'setup_source' });
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Ollama offline')));
  await expect(savePersonalSettings(me, workspace, { mode: 'workspace', revision: 0 }, true))
    .rejects.toMatchObject({ code: 'scriba_ollama_unavailable' });
  expect((await companionProfile(me.userId)).setupWorkspaceId).toBe(workspace);
  expect(await savePersonalSettings(me, workspace, skip, true)).toMatchObject({ mode: 'off', revision: 1 });
  expect(await companionProfile(me.userId)).toEqual({ name: 'Amber', setupWorkspaceId: null, setup });
  const connect = { provider: 'tailscale', origin: 'https://amate.private.ts.net' };
  expect(await configureConnect(me, workspace, connect, 'settings')).toEqual({ ...setup, connect });
  expect(await companionProfile(me.userId)).toEqual({ name: 'Amber', setupWorkspaceId: null, setup: { ...setup, connect } });
  await expect(savePersonalSettings(me, workspace, { ...skip, revision: 1 }, true)).rejects.toMatchObject({ code: 'companion_setup' });
  expect(await db.select().from(aiUsage).where(eq(aiUsage.workspaceId, workspace))).toHaveLength(0);
});

it('allows an admin without a companion profile to update only their own Connect preference', async () => {
  const workspace = me.workspaceId;
  const connect = { provider: 'cloudflare', origin: 'https://amate.example.org' };
  await expect(configureConnect(me, workspace, connect, 'settings')).rejects.toMatchObject({ status: 403 });
  await expect(configureConnect({ ...other, allowedWorkspaceIds: [workspace] }, workspace, connect, 'settings')).rejects.toMatchObject({ status: 403 });
  await expect(configureConnect(other, workspace, { ...connect, origin: 'http://example.org' }, 'settings')).rejects.toMatchObject({ code: 'connect_origin' });
  expect(await configureConnect(other, workspace, connect, 'settings')).toEqual({ connect });
  expect(await companionProfile(other.userId)).toEqual({ name: null, setupWorkspaceId: null, setup: { connect } });
  expect((await companionProfile(me.userId)).setup).toBeNull();
  expect(await configureConnect(other, workspace, { provider: 'local' }, 'settings')).toEqual({ connect: { provider: 'local' } });
});

it('finishes streamed workspace Ollama turns with usage from the final chunk', async () => {
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', 'demo:8b');
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    const frames: unknown[] = [
      { choices: [{ index: 0, delta: { role: 'assistant', content: 'Hola.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    // Ollama omits token counts unless the client explicitly requests them.
    if (body.stream_options?.include_usage) {
      frames.push({ choices: [], usage: { prompt_tokens: 14, completion_tokens: 3, total_tokens: 17 } });
    }
    return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const turn = await sendToScriba(me, me.workspaceId, input(), { ...options, onEvent: () => {} });
  expect(turn).toMatchObject({ state: 'done', answer: 'Hola.' });
  const [usage] = await db.select().from(aiUsage).where(eq(aiUsage.workspaceId, me.workspaceId));
  expect(usage).toMatchObject({ state: 'done', inputTokens: 14, outputTokens: 3 });
});

it('resumes an interrupted multi-step request from its saved page and keeps active work leased', async ({ onTestFinished }) => {
  const workspace = me.workspaceId, thread = randomUUID(), folder = 'Archivo de la semana';
  const original = { requestId: randomUUID(), conversationId: thread, question: 'Crea la carpeta ' + folder };
  const model = 'tools-test';
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', model);
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  vi.stubEnv('VERCEL', '');
  await db.update(workspaces).set({ scribaModel: 'ollama/' + model }).where(eq(workspaces.id, workspace));
  // Advance the request deadlines across two 100-second model steps without making CI wait.
  let elapsedMs = 0;
  const deadlines: { at: number; controller: AbortController }[] = [];
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    deadlines.push({ at: elapsedMs + ms, controller });
    return controller.signal;
  });
  onTestFinished(() => timeout.mockRestore());
  let calls = 0, folderId = '';
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init: RequestInit) => {
    expect(new URL(String(url)).pathname).toBe('/v1/chat/completions');
    calls++;
    elapsedMs += 100_000;
    for (const deadline of deadlines) {
      if (elapsedMs >= deadline.at) deadline.controller.abort(new DOMException('Request deadline', 'TimeoutError'));
    }
    expect(init.signal?.aborted).toBe(false);
    if (calls === 2) {
      const [saved] = await db.select().from(scribaTurns).where(eq(scribaTurns.requestId, original.requestId));
      folderId = saved.steps.find(step => step.tool === 'create_document')?.documentId ?? '';
      expect(folderId).toBeTruthy();
      expect(saved.lastStepAt).not.toBeNull();
      await db.update(scribaTurns).set({ createdAt: new Date(Date.now() - 5 * 60_000) }).where(eq(scribaTurns.id, saved.id));
      expect((await scribaHistory(other, workspace, thread))[0].state).toBe('working');
      await expect(sendToScriba(other, workspace, { ...original, requestId: randomUUID() }, options)).rejects.toMatchObject({ code: 'scriba_busy' });
      throw new DOMException('Step time limit', 'TimeoutError');
    }
    if (calls === 3) {
      const messages = JSON.parse(String(init.body)).messages;
      expect(messages).toContainEqual({ role: 'user', content: original.question });
      expect(messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: expect.stringContaining(folderId) }));
    }
    const first = calls === 1;
    return Response.json({ choices: [{ index: 0, message: first
      ? { role: 'assistant', tool_calls: [{ id: 'create-1', type: 'function', function: { name: 'create_document', arguments: JSON.stringify({ kind: 'folder', title: folder }) } }] }
      : { role: 'assistant', content: 'La carpeta ya está creada.' }, finish_reason: first ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } });
  });
  await expect(sendToScriba(other, workspace, original, options)).rejects.toMatchObject({ code: 'scriba_timeout' });
  const replay = await sendToScriba(other, workspace, original, options);
  expect(replay.state).toBe('failed');
  expect(replay.steps.find(step => step.tool === 'create_document')).toMatchObject({ id: expect.any(Number), tool: 'create_document', state: 'done', createdDocumentId: folderId });
  const resumed = await sendToScriba(other, workspace, { requestId: randomUUID(), conversationId: thread, question: 'Continúa.' }, options);
  expect(resumed.answer).toBe('La carpeta ya está creada.');
  expect(calls).toBe(3);
  expect(await db.select({ id: documents.id }).from(documents).where(and(eq(documents.workspaceId, workspace), eq(documents.title, folder)))).toEqual([{ id: folderId }]);
});

it('identifies an unreachable workspace Ollama service', async () => {
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', 'unreachable-test');
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  await db.update(workspaces).set({ scribaModel: 'ollama/unreachable-test' }).where(eq(workspaces.id, me.workspaceId));
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND ollama'), { code: 'ENOTFOUND' }) });
  });
  await expect(sendToScriba(other, me.workspaceId, input(), options)).rejects.toMatchObject({ code: 'scriba_ollama_unavailable' });
});

it("uses the selected member key for real SDK requests, keeps it write-only and avoids the billing ledger", async () => {
  await db.insert(companionProfiles).values({ userId: me.userId, setupWorkspaceId: me.workspaceId, name: 'Nóra', setup: { storage: { kind: 'local' }, connect: { provider: 'local' } } });
  const key = "private-test-member-key";
  const model = "claude-sonnet-4-6";
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit) => {
    const path = new URL(String(url));
    expect(path.hostname).toBe("api.anthropic.com");
    expect(new Headers(init.headers).get("x-api-key")).toBe(key);
    calls.push(path.pathname);
    if (path.pathname === "/v1/models")
      return Response.json({ data: [{ id: model, display_name: "Sonnet" }] });
    expect(JSON.parse(String(init.body))).toMatchObject({
      model,
      tools: expect.any(Array),
    });
    expect(JSON.stringify(JSON.parse(String(init.body)).system)).toContain('Nóra');
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: "Respuesta privada" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 42, output_tokens: 2 },
    });
  });
  for (const mode of ["key", "subscription"] as const) {
    const revision = (await personalSettings(me, me.workspaceId)).active
      .revision;
    const saved = await savePersonalSettings(me, me.workspaceId, {
      mode,
      provider: "anthropic",
      model,
      key,
      revision,
    }, mode === 'key');
    expect(await companionProfile(me.userId)).toMatchObject({ name: 'Nóra', setupWorkspaceId: null });
    expect(saved).toMatchObject({ mode, hasCredential: true });
    expect(JSON.stringify(saved)).not.toContain(key);
    const row = await preference(me);
    expect(row.credentials).toBeTruthy();
    expect(row.credentials).not.toContain(key);
    expect(
      (await sendToScriba(me, me.workspaceId, input(), options)).answer,
    ).toBe("Respuesta privada");
  }
  expect(calls.filter((p) => p === "/v1/messages")).toHaveLength(2);
  expect(
    await db
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.workspaceId, me.workspaceId)),
  ).toEqual([]);
  expect(
    (await personalSettings(other, me.workspaceId)).active.hasCredential,
  ).toBe(false);
  await expect(
    listPersonalModels(other, me.workspaceId, {
      mode: "key",
      provider: "anthropic",
    }),
  ).rejects.toMatchObject({ code: "scriba_credential" });
  await expect(
    savePersonalSettings(me, me.workspaceId, { mode: "off", revision: 0 }),
  ).rejects.toMatchObject({
    status: 409,
  });
  await savePersonalSettings(me, me.workspaceId, { mode: "off", revision: 2 });
  expect((await preference(me)).credentials).toBeNull();
  await expect(
    sendToScriba(me, me.workspaceId, input(), options),
  ).rejects.toMatchObject({
    code: "scriba_off",
  });
  await db
    .delete(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, me.workspaceId),
        eq(workspaceMembers.userId, me.userId),
      ),
    );
  expect(await preference(me)).toBeUndefined();
});

it("sends OpenAI API usage only to the member’s key and excludes it from the Amate ledger", async () => {
  vi.stubEnv("OPENAI_API_KEY", "operator-key");
  const model = "gpt-member-test";
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit) => {
    const path = new URL(String(url));
    expect(path.origin).toBe("https://api.openai.com");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer member-project-key",
    );
    if (path.pathname === "/v1/models")
      return Response.json({ data: [{ id: model }] });
    expect(path.pathname).toBe("/v1/responses");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model,
      store: false,
      tools: expect.any(Array),
    });
    return Response.json({
      id: "r1",
      model,
      created_at: 1,
      status: "completed",
      output: [
        {
          type: "message",
          id: "m1",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: "Hola desde tu organización.",
              annotations: [],
            },
          ],
        },
      ],
      usage: { input_tokens: 2, output_tokens: 4, total_tokens: 6 },
    });
  });
  await savePersonalSettings(me, me.workspaceId, {
    mode: "key",
    provider: "openai",
    model,
    key: "member-project-key",
    revision: 0,
  });
  expect(
    (await sendToScriba(me, me.workspaceId, input(), options)).answer,
  ).toBe("Hola desde tu organización.");
  expect(
    await db
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.workspaceId, me.workspaceId)),
  ).toEqual([]);
});

it("binds ChatGPT OAuth to the member, validates nonce and grants, refreshes once and accepts only complete streamed tool decisions", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const clientId = "oaiapp_test";
  const model = "gpt-test";
  const entry = await beginOAuth(me, "openai", 0, "session-1", null, "en");
  const query = new URL(entry.url).searchParams;
  expect(query.get("redirect_uri")).toBe(
    "http://127.0.0.1:3000/api/scriba/oauth/openai",
  );
  expect(query.get("code_challenge_method")).toBe("S256");
  expect(query.get("state")).toBe(entry.attempt.state);
  expect(query.get("client_id")).toBe("dynamic_agent_client");
  expect(query.get("agent_name_hint")).toBe("a·mate Amber");
  let nonce = "wrong";
  let scope = "openid email";
  let refreshes = 0;
  let inference = 0;
  let revoked = false;
  let interrupt = false;
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit) => {
    const path = new URL(String(url));
    if (path.pathname.endsWith("/jwks.json"))
      return Response.json({
        keys: [{ ...(await exportJWK(publicKey)), alg: "RS256", kid: "test" }],
      });
    if (path.pathname.endsWith("/oauth/token")) {
      const form = new URLSearchParams(String(init.body));
      expect(form.get("client_id")).toBe(clientId);
      if (form.get("grant_type") === "refresh_token") {
        refreshes++;
        expect(form.get("refresh_token")).toBe("r1");
        return Response.json({
          access_token: "a2",
          refresh_token: "r2",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      expect(form.get("code_verifier")).toBe(entry.attempt.verifier);
      const jwt = await new SignJWT({ nonce, email: "user@example.test" })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer("https://auth.openai.com")
        .setAudience(clientId)
        .setSubject("subject")
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({
        access_token: "a1",
        refresh_token: "r1",
        token_type: "Bearer",
        expires_in: 1,
        id_token: jwt,
        scope,
      });
    }
    if (path.pathname.endsWith("/oauth/revoke")) {
      revoked = new URLSearchParams(String(init.body)).get("token") === "r2";
      return new Response(null);
    }
    if (path.pathname === "/v1/models")
      return Response.json({
        models: [{ slug: model, visibility: "list", display_name: "Model" }],
      });
    expect(path.href).toBe("https://api.openai.com/v1/responses");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer a2");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model, store: false, stream: true });
    expect(body.max_output_tokens).toBeUndefined();
    expect(body.input.some((m: { role?: string }) => m.role === "system")).toBe(
      false,
    );
    expect(body.tools[0]).toMatchObject({ type: "namespace", name: "amate" });
    if (interrupt)
      return new Response("data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    inference++;
    const output =
      inference === 1
        ? [
            {
              type: "function_call",
              call_id: "c1",
              id: "fc1",
              name: "list_documents",
              namespace: "amate",
              arguments: "{}",
            },
          ]
        : [
            {
              type: "message",
              id: "m2",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: "Listo desde ChatGPT.",
                  annotations: [],
                },
              ],
            },
          ];
    if (inference === 2)
      expect(body.input).toContainEqual(
        expect.objectContaining({
          type: "function_call_output",
          call_id: "c1",
        }),
      );
    const response = {
      id: "response-" + inference,
      object: "response",
      created_at: 123456,
      model,
      status: "completed",
      output,
      usage: { input_tokens: 8, output_tokens: 3, total_tokens: 11 },
    };
    const events = [
      { type: 'response.output_item.added', item: { id: 'internal', type: 'reasoning' } },
      { type: 'response.reasoning_summary_text.delta', item_id: 'internal', delta: 'private trace' },
      { type: 'response.output_text.delta', item_id: 'internal', delta: 'unmatched text' },
      { type: 'response.function_call_arguments.delta', item_id: 'fc1', delta: 'private arguments' },
      ...(inference === 1 ? [
        { type: 'response.output_item.added', item: { id: 'partial', type: 'function_call', name: 'create_application_draft' } },
        { type: 'response.function_call_arguments.delta', item_id: 'partial', delta: 'private source'.repeat(100) },
        { type: 'response.output_item.done', item: { id:'partial' } },
      ] : []),
      ...(inference === 2 ? [
        { type: 'response.output_item.added', item: { id: 'm2', type: 'message', role: 'assistant' } },
        { type: 'response.output_text.delta', item_id: 'm2', delta: 'Listo desde ' },
        { type: 'response.output_text.delta', item_id: 'm2', delta: 'ChatGPT.' },
      ] : []),
      { type: 'response.completed', response },
    ];
    return new Response(
      events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      {
        headers: { "Content-Type": "text/event-stream" },
      },
    );
  });
  const params = new URLSearchParams({
    code: "test-code",
    client_id: clientId,
  });
  await expect(finishOAuth(entry.attempt, params)).rejects.toMatchObject({
    code: "scriba_consent",
  });
  scope = "openid resource.invoke chatgpt.tokens.use.direct";
  await expect(finishOAuth(entry.attempt, params)).rejects.toMatchObject({
    code: "scriba_oauth",
  });
  nonce = entry.attempt.nonce;
  await finishOAuth(entry.attempt, params);
  const current = await preference(me);
  expect(current.accountLabel).toBe("user@example.test");
  expect(current.credentials).not.toContain("user@example.test");
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'false');
  await expect(memberAccessToken(current)).rejects.toMatchObject({ code: 'scriba_subscriptions_disabled' });
  expect(refreshes).toBe(0);
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'true');
  expect(
    await Promise.all([memberAccessToken(current), memberAccessToken(current)]),
  ).toEqual(["a2", "a2"]);
  expect(refreshes).toBe(1);
  const request = input();
  const events: ScribaEvent[] = [];
  expect(
    (await sendToScriba(me, me.workspaceId, request, { ...options, onEvent: event => events.push(event) })).answer,
  ).toBe("Listo desde ChatGPT.");
  expect(events.filter(event => event.type === 'text').map(event => event.delta)).toEqual(['Listo desde ', 'ChatGPT.']);
  expect(events.filter(event => event.type === 'text-start')).toHaveLength(2);
  expect(events.filter(event => event.type === 'application-input')).toEqual([0,1].map(kib => ({ type:'application-input', kib })));
  expect(JSON.stringify(events)).not.toContain('private source');
  expect(events.filter(event => event.type === 'step').map(event => event.step.tool)).not.toContain('create_application_draft');
  expect(
    (await sendToScriba(me, me.workspaceId, request, options)).answer,
  ).toBe("Listo desde ChatGPT.");
  expect(inference).toBe(2);
  interrupt = true;
  await expect(
    sendToScriba(me, me.workspaceId, input(), options),
  ).rejects.toThrow();
  vi.stubEnv('SCRIBA_SUBSCRIPTIONS_ENABLED', 'false');
  await savePersonalSettings(me, me.workspaceId, { mode: "off", revision: 1 });
  expect(revoked).toBe(true);
  expect(
    (await db.select().from(scribaPreferences).where(memberFilter(me)))[0]
      .credentials,
  ).toBeNull();
});

it("connects Gemini with its read-only scope and refreshes older Gemini grants", async () => {
  const clientId = "test-google-client";
  const project = "test-gemini-project";
  const retriever = "https://www.googleapis.com/auth/generative-language.retriever";
  const cloud = "https://www.googleapis.com/auth/cloud-platform";
  vi.stubEnv("SCRIBA_GOOGLE_CLIENT_ID", clientId);
  vi.stubEnv("SCRIBA_GOOGLE_CLIENT_SECRET", "test-secret");
  const { url, attempt } = await beginOAuth(me, "google", 0, "test-session", project);
  expect(new URL(url).searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", retriever + ".readonly"]);

  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const idToken = await new SignJWT({ nonce: attempt.nonce })
    .setProtectedHeader({ alg: "RS256", kid: "google-test" })
    .setIssuer("https://accounts.google.com")
    .setAudience(clientId)
    .setSubject("member")
    .setExpirationTime("5m")
    .sign(privateKey);
  let granted = cloud;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    const remote = new URL(String(input));
    if (remote.href === "https://oauth2.googleapis.com/token") {
      if (new URLSearchParams(String(init.body)).get("grant_type") === "refresh_token")
        return Response.json({ access_token: "renewed", token_type: "Bearer", expires_in: 3600, scope: granted });
      return Response.json({
        id_token: idToken, access_token: "access", refresh_token: "refresh",
        token_type: "Bearer", expires_in: 60, scope: granted,
      });
    }
    if (remote.href === "https://www.googleapis.com/oauth2/v3/certs")
      return Response.json({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256", kid: "google-test" }] });
    expect(remote.origin + remote.pathname).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(new Headers(init.headers).get("x-goog-user-project")).toBe(project);
    return Response.json({ models: [{ name: "models/gemini-test", supportedGenerationMethods: ["generateContent"] }] });
  });
  const params = new URLSearchParams({ code: "test-code" });
  await expect(finishOAuth(attempt, params)).rejects.toMatchObject({ code: "scriba_consent" });
  granted = "openid email " + retriever + ".readonly";
  await expect(finishOAuth(attempt, params)).resolves.toBe("connected");
  const saved = await preference(me);
  expect(saved).toMatchObject({ provider: "google", project, model: "gemini-test" });
  granted = cloud + " " + retriever;
  await expect(memberAccessToken(saved)).resolves.toBe("renewed");
});

it("pins Gemini requests to the selected project or API key, including when ambient server keys exist", async () => {
  vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "server-key");
  const seen: Headers[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init: RequestInit) => {
    expect(new URL(String(url)).hostname).toBe(
      "generativelanguage.googleapis.com",
    );
    seen.push(new Headers(init.headers));
    return Response.json({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "Hola" }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: 1,
        candidatesTokenCount: 1,
        totalTokenCount: 2,
      },
    });
  });
  const call = {
    prompt: [
      {
        role: "user" as const,
        content: [{ type: "text" as const, text: "Hola" }],
      },
    ],
  };
  const id = "gemini-2.5-flash";
  await personalModel("google", id, { key: "personal-key" }).doGenerate(call);
  await personalModel("google", id, {
    token: "my-token",
    project: "my-project",
  }).doGenerate(call);
  expect(seen[0].get("x-goog-api-key")).toBe("personal-key");
  expect(seen[1].has("x-goog-api-key")).toBe(false);
  expect(seen[1].get("authorization")).toBe("Bearer my-token");
  expect(seen[1].get("x-goog-user-project")).toBe("my-project");
});

it('relays UI actions from a server-side model to its tab and does not replay them with the turn', async () => {
  const workspace = me.workspaceId, model = 'remote-interface-test';
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', model);
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  await db.update(workspaces).set({ scribaModel: 'ollama/' + model }).where(eq(workspaces.id, workspace));
  const control = { ref: 'c17', kind: 'search', label: 'Buscar documentos' };
  const calls = [{ name: 'inspect_interface', input: { text: '' } }, { name: 'press_interface', input: { ref: control.ref } }];
  let count = 0;
  vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init: RequestInit) => {
    const call = calls[count++];
    const body = JSON.parse(String(init.body));
    if (!call) expect(JSON.parse(body.messages.at(-1).content)).toMatchObject({ applied: true, control });
    return Response.json({ choices: [{ index: 0, message: call ? { role: 'assistant', tool_calls: [
      { id: randomUUID(), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } },
    ] } : { role: 'assistant', content: 'Abrí el buscador.' }, finish_reason: call ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 } });
  });
  const message = { ...input(), question: 'Abre el buscador.' };
  const replies: Promise<unknown>[] = [];
  const turn = await sendToScriba(me, workspace, message, { ...options, interactive: true, transport: {
    signal: AbortSignal.timeout(10_000),
    send(event) {
      if (event.type !== 'interface') throw new Error('Expected a browser UI request');
      const body = event.command.action === 'inspect' ? { controls: [control], more: false, searching: false } : { applied: true };
      replies.push(deliverLocalReply(me, workspace, { step: event.step, requestId: message.requestId, reply: { ok: true, body: JSON.stringify(body) } }));
    },
  } });
  await Promise.all(replies);
  expect(turn.answer).toBe('Abrí el buscador.');
  expect(replies).toHaveLength(2);
  expect((await sendToScriba(me, workspace, message, options)).answer).toBe(turn.answer);
  expect(count).toBe(3);
});

it('only operates inspected controls for live documents in the current workspace', async () => {
  const workspace = me.workspaceId, folder = randomUUID(), elsewhere = randomUUID();
  await db.insert(workspaces).values({ id: elsewhere, name: 'Otro espacio', createdBy: me.userId });
  try {
    await db.insert(workspaceMembers).values({ workspaceId: elsewhere, userId: me.userId, role: 'admin' });
    const foreign = randomUUID();
    await db.insert(documents).values([
      { id: folder, workspaceId: workspace, title: 'Carpeta', kind: 'folder', createdBy: me.userId },
      { id: foreign, workspaceId: elsewhere, title: 'Otra carpeta', kind: 'folder', createdBy: me.userId },
    ]);
    const visible = { ref: 'c1', kind: 'folder', label: 'Carpeta', documentId: folder };
    const browser = vi.fn(async () => ({ ok: true as const, body: JSON.stringify({ more: false, searching: false, controls: [
      visible, { ref: 'c2', kind: 'folder', label: 'Otra carpeta', documentId: foreign },
    ] }) }));
    const tools = interfaceTools({ userId: me.userId, allowedWorkspaceIds: [workspace] }, workspace, scribaActivity(), browser, AbortSignal.timeout(5000));
    const context = { toolCallId: 'interface', messages: [], context: {} };
    const press = (ref: string) => tools.press_interface.execute!({ ref }, context);
    await expect(press('c1')).rejects.toMatchObject({ status: 409 });
    await expect(tools.inspect_interface.execute!({ text: '' }, context)).resolves.toMatchObject({ controls: [visible] });
    await expect(press('c2')).rejects.toMatchObject({ status: 409 });
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, folder));
    await expect(press('c1')).rejects.toMatchObject({ status: 404 });
    expect(browser).toHaveBeenCalledTimes(1);
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, elsewhere));
  }
});

it("routes Ollama to the initiating browser, accepts each step once and isolates replies from other members", async () => {
  await savePersonalSettings(me, me.workspaceId, {
    mode: "ollama",
    model: "local:latest",
    revision: 0,
  });
  const question = input();
  let deliveries = 0;
  let delivered: Promise<void> | undefined;
  const turn = await sendToScriba(me, me.workspaceId, question, {
    ...options,
    transport: {
      signal: AbortSignal.timeout(15000),
      send: (step) => {
        if (step.type !== 'ollama') throw new Error('Expected Ollama inference');
        deliveries++;
        delivered = (async () => {
          expect(JSON.parse(step.body)).toMatchObject({
            model: "local:latest",
            tools: expect.any(Array),
          });
          expect(JSON.parse(step.body).tools.map((t: { function: { name: string } }) => t.function.name)).not.toContain('inspect_interface');
          const raw = {
            step: step.step,
            requestId: question.requestId,
            reply: {
              ok: true,
              body: JSON.stringify({
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "Ollama local" },
                    finish_reason: "stop",
                  },
                ],
              }),
            },
          };
          await expect(
            deliverLocalReply(other, me.workspaceId, raw),
          ).rejects.toMatchObject({ status: 409 });
          await deliverLocalReply(me, me.workspaceId, raw);
          await expect(
            deliverLocalReply(me, me.workspaceId, raw),
          ).rejects.toMatchObject({ status: 409 });
        })();
      },
    },
  });
  await delivered;
  expect(turn.answer).toBe("Ollama local");
  expect(deliveries).toBe(1);
  const [row] = await db
    .select()
    .from(scribaTurns)
    .where(eq(scribaTurns.workspaceId, me.workspaceId));
  expect(row).toMatchObject({
    localStep: null,
    localReply: null,
    state: "done",
  });
  expect(
    await db
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.workspaceId, me.workspaceId)),
  ).toEqual([]);
});

it('accepts an identical retried browser chunk once and rejects an overlapping replacement', async () => {
  const requestId = randomUUID(), step = randomUUID(), id = randomUUID();
  await db.insert(scribaTurns).values({ id, requestId, localStep: step, workspaceId: me.workspaceId, userId: me.userId, role: 'admin', question: 'Prueba de escritura' });
  const send = (chunk: string, offset: number) => deliverLocalReply(me, me.workspaceId, { step, requestId, chunk, offset });
  await send('ñ🎲', 0);
  await send('ñ🎲', 0);
  await expect(send('🎲ñ', 0)).rejects.toMatchObject({ status: 409 });
  await send(' fin', Buffer.byteLength('ñ🎲'));
  await deliverLocalReply(me, me.workspaceId, { step, requestId, reply: { ok: true, streamed: true } });
  await expect(send('nuevo', 0)).rejects.toMatchObject({ status: 409 });
  const [row] = await db.select({ body: scribaTurns.localReply }).from(scribaTurns).where(eq(scribaTurns.id, id));
  expect(row.body).toBe('=ñ🎲 fin');
});

it('forwards ChatGPT section input only for an offered edit tool and keeps it out of chat', async () => {
  const writing = { start: vi.fn(), delta: vi.fn(), end: vi.fn(), clear: vi.fn(), close: vi.fn() };
  const chat = vi.fn();
  const model = personalModel('openai', 'subscription-test', { token: 'disposable-token', project: null }, chat, writing);
  vi.stubGlobal('fetch', async () => {
    const events = [
      { type: 'response.output_item.added', item: { id: 'item-1', call_id: 'call-1', name: 'edit_section', type: 'function_call' } },
      { type: 'response.function_call_arguments.delta', item_id: 'different-item', delta: 'unrelated' },
      { type: 'response.function_call_arguments.delta', item_id: 'item-1', delta: '{"markdown":"texto' },
      { type: 'response.function_call_arguments.delta', item_id: 'item-1', delta: ' en curso"}' },
      { type: 'response.completed', response: { id: 'r1', object: 'response', created_at: 1, model: 'subscription-test', status: 'completed',
        output: [{ type: 'message', id: 'msg', role: 'assistant', content: [{ type: 'output_text', text: 'Listo.', annotations: [] }] }],
        usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 } } },
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await model.doGenerate({ prompt: [], tools: [{ type: 'function', name: 'edit_section', inputSchema: { type: 'object' } }] });
  await model.doGenerate({ prompt: [], tools: [] });
  expect(writing.start.mock.calls).toEqual([['call-1']]);
  expect(writing.delta.mock.calls).toEqual([['call-1', '{"markdown":"texto'], ['call-1', ' en curso"}']]);
  expect(JSON.stringify(chat.mock.calls)).not.toContain('markdown');
});

it('streams personal model text and keeps raw tool data out of the activity trace', async () => {
  const model = 'claude-sonnet-4-6';
  const events: ScribaEvent[] = [];
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init: RequestInit) => {
    if (new URL(String(url)).pathname === '/v1/models')
      return Response.json({ data: [{ id: model, display_name: 'Sonnet' }] });
    expect(JSON.parse(String(init.body)).stream).toBe(true);
    const data = [
      { type: 'message_start', message: { id: 'msg_member', type: 'message', model, role: 'assistant', content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 42, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ...['Respuesta ', 'en partes.'].map(text => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
      { type: 'message_stop' },
    ];
    return new Response(data.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await savePersonalSettings(me, me.workspaceId, { mode: 'key', provider: 'anthropic', key: 'member-key', model, revision: 0 });
  const turn = await sendToScriba(me, me.workspaceId, input(), { ...options, onEvent: event => events.push(event) });
  expect(turn.answer).toBe('Respuesta en partes.');
  expect(events.filter(e => e.type === 'text').map(e => e.delta)).toEqual(['Respuesta ', 'en partes.']);
  expect(events).toContainEqual({ type: 'step', step: { id: 0, tool: 'read_memory', state: 'running' } });
  expect(turn.steps).toContainEqual({ id: 0, tool: 'read_memory', state: 'done' });
  expect(JSON.stringify(turn.steps)).not.toContain('member-key');
});

it('lets a reader present validated figures, replay them and ask about them later', async () => {
  const model = 'visuals-test';
  vi.stubEnv('AMATE_AI_PROVIDER', 'ollama');
  vi.stubEnv('OLLAMA_MODEL', model);
  vi.stubEnv('KNOWLEDGE_EMBEDDINGS', 'off');
  await db.update(workspaces).set({ scribaModel: 'ollama/' + model }).where(eq(workspaces.id, me.workspaceId));
  const data = { layout: 'bars', title: 'Diferencia semanal', unit: 'EUR', items: [{ label: 'Semana uno', value: -15 }, { label: 'Semana dos', value: 0 }] };
  const thread = randomUUID();
  let calls = 0;
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init: RequestInit) => {
    expect(new URL(String(url)).pathname).toBe('/v1/chat/completions');
    const body = JSON.parse(String(init.body));
    const names = body.tools.map((spec: { function: { name: string } }) => spec.function.name);
    expect(names).toContain('present_data');
    expect(names).not.toContain('create_document');
    calls++;
    if (calls === 3) expect(body.messages).toContainEqual(expect.objectContaining({ role: 'assistant', content: expect.stringContaining('Semana uno: -15 EUR') }));
    const first = calls === 1;
    const message = first
      ? { role: 'assistant', tool_calls: [{ id: 'v1', type: 'function', function: { name: 'present_data', arguments: JSON.stringify(data) } }] }
      : { role: 'assistant', content: calls === 2 ? '' : 'La primera semana tuvo un valor negativo.' };
    return Response.json({ choices: [{ index: 0, message, finish_reason: first ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } });
  });
  const events: ScribaEvent[] = [];
  const request = { ...input(), conversationId: thread, question: '¿Cómo se comparan -15 y 0 EUR en una gráfica?' };
  const result = await sendToScriba(me, me.workspaceId, request, { ...options, onEvent: event => events.push(event) });
  const card = { id: expect.any(Number), tool: 'present_data', state: 'done', presentation: data };
  expect(result).toMatchObject({ state: 'done', answer: 'La visualización está lista.', changes: { documents: false } });
  expect(events).toContainEqual({ type: 'step', step: card });
  expect(result.steps).toContainEqual(card);
  expect((await sendToScriba(me, me.workspaceId, request, options)).steps).toEqual(result.steps);
  expect((await scribaHistory(me, me.workspaceId, thread))[0].steps).toEqual(result.steps);
  expect(await scribaHistory(other, me.workspaceId, thread)).toEqual([]);
  await sendToScriba(me, me.workspaceId, { ...input(), conversationId: thread, question: '¿Cuál fue negativa?' }, options);
  expect(calls).toBe(3);
});
