import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("PI_LARK_DEBUG does not write files or stderr while preserving SDK error and 21001 token policy handling", async () => {
  const root = await mkdtemp(join(tmpdir(), "lark-debug-removed-"));
  await mkdir(join(root, ".pi/lark"), { recursive: true });
  try {
    // Node 22 emits an experimental node:sqlite notice independently of Lark's diagnostics.
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", import.meta.resolve("tsx"), "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { LarkTransport } from ${JSON.stringify(new URL("../../../../packages/pi-lark/src/lark.ts", import.meta.url).href)};
      import { PermissionPolicyError } from ${JSON.stringify(new URL("../../../../packages/pi-lark/src/registration.ts", import.meta.url).href)};

      let receiveHandler;
      let http;
      let wsCallbacks;
      const reported = [];
      const delivered = [];
      const apiBody = {
        code: 230001,
        msg: "response-secret-payload",
        error: { log_id: "log-123", details: "nested-secret-payload" },
      };
      let messageCalls = 0;
      const sdk = {
        Client: class {
          constructor(options) { http = options.httpInstance; }
          cardkit = {
            v1: {
              card: {
                create: async () => { throw new Error("cardkit-secret-payload"); },
                settings: async () => ({ code: 0 }),
              },
              cardElement: { content: async () => ({ code: 0 }) },
            },
          };
          im = {
            v1: {
              message: {
                create: async () => {
                  messageCalls++;
                  if (messageCalls === 1) return apiBody;
                  if (messageCalls >= 2 && messageCalls <= 4) {
                    const error = new Error("HTTP failed");
                    error.response = { status: 502, data: { msg: "http-secret-payload" } };
                    error.config = { headers: { Authorization: "request-secret" } };
                    throw error;
                  }
                  return { code: 0, data: { message_id: "out-1" } };
                },
                patch: async () => ({ code: 0 }),
              },
            },
          };
          async request() { return { code: 0, bot: { open_id: "ou_bot" } }; }
        },
        EventDispatcher: class {
          register(handles) { receiveHandler = handles["im.message.receive_v1"]; }
        },
        WSClient: class {
          constructor(options) { wsCallbacks = options; }
          async start() { wsCallbacks.onReady?.(); }
          close() {}
        },
        defaultHttpInstance: {
          async request(options) {
            if (options.url.endsWith("/throw")) {
              const error = new Error("HTTP failed");
              error.response = { status: 429, headers: { "retry-after": "5" }, data: apiBody };
              error.config = { headers: { Authorization: "request-secret" } };
              throw error;
            }
            return apiBody;
          },
          async post(url) {
            if (url.endsWith("/open-apis/auth/v3/tenant_access_token/internal")) {
              const error = new Error("policy");
              error.response = { status: 400, data: { code: 21001, msg: "token-secret-payload" } };
              throw error;
            }
            return apiBody;
          },
        },
      };

      const cfg = { version: 2, locale: "en", brand: "lark", appId: "cli_test", appSecret: "request-secret", allowlist: [], commands: {} };
      const transport = new LarkTransport(cfg, (err) => reported.push(err.message), sdk);
      await transport.start(async (msg) => { delivered.push(msg); });

      // Unmentioned group message (filtered before delivery) and DM/unparsable events must not be logged.
      await receiveHandler({
        sender: { sender_type: "user", sender_id: { open_id: "ou_u1" } },
        message: { message_id: "om_group", chat_id: "oc_group", chat_type: "group", message_type: "text", content: '{"text":"PRIVATE_GROUP_CHATTER"}' },
      });
      await receiveHandler({
        sender: { sender_type: "user", sender_id: { open_id: "ou_u1" } },
        message: { message_id: "om_dm", chat_id: "oc_dm", chat_type: "p2p", message_type: "text", content: '{"text":"PRIVATE_DM_CONTENT"}' },
      });
      await receiveHandler({
        sender: { sender_type: "user", sender_id: { open_id: "ou_u1" } },
        message: { message_id: "om_bad", chat_id: "oc_dm", chat_type: "p2p", message_type: "text", content: "not-json-PRIVATE_BAD" },
      });
      assert.deepEqual(delivered.map((m) => m.id), ["om_dm", "om_bad"]);

      // SDK API error handling remains sanitized and intact.
      await assert.rejects(transport.send("oc_dm", "hi"), /Lark API error 230001\\./);
      await assert.rejects(transport.send("oc_dm", "hi"), /Lark HTTP 502\\./);
      const stream = await transport.startStream("oc_dm", "fallback");
      await stream.close();
      await http.request({ method: "PATCH", url: "https://open.larksuite.com/throw" }).catch(() => {});
      assert.ok(reported.some((m) => m === "Lark API error 230001."));
      assert.ok(reported.some((m) => m === "Lark HTTP 502."));
      assert.ok(reported.every((m) => !/secret|PRIVATE/.test(m)));
      await transport.stop();

      // Startup tenant-token 21001 policy handling remains intact without secret leaks.
      const policyTransport = new LarkTransport(cfg, undefined, {
        ...sdk,
        Client: class {
          constructor(options) { this.http = options.httpInstance; }
          async request() {
            return this.http.post("https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", { app_secret: "request-secret" });
          }
        },
      });
      await assert.rejects(policyTransport.start(async () => {}), (err) => {
        assert.ok(err instanceof PermissionPolicyError);
        assert.equal(err.stage, "token");
        assert.match(err.message, /21001/);
        assert.doesNotMatch(err.message, /token-secret-payload|request-secret/);
        return true;
      });
    `], { cwd: root, env: { ...process.env, PI_LARK_DEBUG: "1" }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    await assert.rejects(access(join(root, ".pi/lark/debug.log")), { code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});
