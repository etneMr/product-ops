import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { clientCalls, formatHops, matchRoute, parseProtoRoutes, snake, traceRoute } from "./route";

const PROTO_AGENT = `service CsAgentRpc {
  rpc UpdateAgent(UpdateAgentReq) returns (UpdateAgentResp) {
    option (google.api.http) = {
      post : "/cs/v1/agent/{uid}"
      body: "*"
    };
  }
  rpc Internal(Req) returns (Resp) {}
}`;
const PROTO_CHAT = `service CsChatRpc {
  rpc CloseConversation(Req) returns (Resp) {
    option (google.api.http) = {
      post: "/cs/v1/conversations/{id}/close"
    };
  }
}`;

test("parseProtoRoutes / matchRoute / snake / clientCalls", () => {
  const p = parseProtoRoutes(PROTO_AGENT, "cs-agent-rpc");
  assert.deepEqual(p.rpcs, ["UpdateAgent", "Internal"]);
  assert.deepEqual(p.routes, [{ service: "cs-agent-rpc", rpc: "UpdateAgent", verb: "POST", path: "/cs/v1/agent/{uid}" }]);
  assert.equal(matchRoute(p.routes, "/cs/v1/agent/42?x=1")[0]?.rpc, "UpdateAgent");
  assert.equal(matchRoute(p.routes, "/cs/v1/agent/{id}", "POST").length, 1);
  assert.equal(matchRoute(p.routes, "/cs/v1/agent/42", "GET").length, 0);
  assert.equal(matchRoute(p.routes, "/cs/v1/agent/42/extra").length, 0);
  assert.equal(snake("ConfirmAvatarUpload"), "confirm_avatar_upload");
  assert.equal(snake("GetAIAgent"), "get_ai_agent");
  assert.deepEqual(clientCalls("l.svcCtx.CsChatRpcClient.CloseConversation(ctx, x)\nl.svcCtx.RedisClient.Get(k)\nl.svcCtx.PassportClient.Foo(c)"), [{ client: "CsChatRpc", rpc: "CloseConversation" }, { client: "Passport", rpc: "Foo" }]);
});

function repo(root: string, files: Record<string, string>): string {
  mkdirSync(root, { recursive: true });
  for (const [f, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), text); }
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  execFileSync("git", ["-C", root, "add", "."]);
  return root;
}

test("traceRoute: URL -> proto -> handler -> RPC sang service kế, dừng ở trần nhảy", async () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "route-")));
  const proto = repo(path.join(base, "proto-repo"), { "cs-agent-rpc/cs-agent-rpc.proto": PROTO_AGENT, "cs-chat-rpc/cs-chat-rpc.proto": PROTO_CHAT });
  const agent = repo(path.join(base, "cs-agent-rpc"), {
    "internal/logic/agent/update_agent_logic.go": "package agent\n\nfunc (l *UpdateAgentLogic) UpdateAgent(in *Req) (*Resp, error) {\n\t_, err := l.svcCtx.CsChatRpcClient.CloseConversation(l.ctx, nil)\n\treturn nil, err\n}\n",
  });
  const chat = repo(path.join(base, "cs-chat-rpc"), {
    "internal/logic/conv/close_conversation_logic.go": "package conv\n\nfunc (l *CloseConversationLogic) CloseConversation(in *Req) (*Resp, error) {\n\treturn nil, nil\n}\n",
  });
  const roots: Record<string, string> = { "cs-agent-rpc": agent, "cs-chat-rpc": chat };
  const hops = await traceRoute("POST /cs/v1/agent/7".split(" ")[1]!, { protoRoot: proto, serviceRoot: async (s) => roots[s] }, "POST");
  assert.deepEqual(hops.map((h) => `${h.service}.${h.rpc}|${h.via}|${h.file}|${h.line}`), [
    "cs-agent-rpc.UpdateAgent|url|internal/logic/agent/update_agent_logic.go|3",
    "cs-chat-rpc.CloseConversation|call|internal/logic/conv/close_conversation_logic.go|3",
  ]);
  assert.match(formatHops("/cs/v1/agent/7", hops), /cs-agent-rpc\.UpdateAgent → cs-chat-rpc\.CloseConversation|cs-agent-rpc\.UpdateAgent → cs-chat-rpc/);
  assert.deepEqual(await traceRoute("/nope/v1/x", { protoRoot: proto, serviceRoot: async () => undefined }), []);
});
