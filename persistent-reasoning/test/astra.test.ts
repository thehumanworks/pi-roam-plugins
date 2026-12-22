import assert from "node:assert/strict";
import test from "node:test";
import { utc } from "../core/budget.ts";
import { astraRequest } from "../strategies/codex/request.ts";

const model = "gpt-6.3-astra";
const now = Date.parse("2026-12-21T19:37:09Z");
const deadline = now + 86400000;
const time = { type: "function", name: "curr_time" };
const sleep = { type: "function", name: "sleep" };
const read = { type: "function", name: "read" };
const result = { type: "function_call_output", call_id: "abc", output: "OK" };

test("combine incremental and initial clock declarations without altering the source or replay", () => {
  const added = { type: "additional_tools", tools: [time, sleep] };
  const search = { type: "tool_search_output", call_id: "find", tools: [time, read] };
  const call = { type: "function_call", namespace: "clock", name: "curr_time", call_id: "abc" };
  const payload = {
    model, stream: true, store: false, reasoning: {effort:"max", summary:"auto"},
    tools: [read, time], input: [added, search, call, result], include: ["reasoning.encrypted_content"],
  };
  const original = structuredClone(payload);
  const wire = astraRequest(payload,deadline,now);
  assert.deepEqual(payload, original);
  assert.deepEqual(wire.reasoning, {effort:"disabled"});
  assert.deepEqual(wire.include, payload.include);
  assert.deepEqual(wire.tools, [read, {
    type:"namespace", name:"clock", description:"Tools for reading and waiting on time.", tools:[time,sleep],
  }]);
  const input = wire.input as {content: string}[];
  assert.deepEqual(input.slice(0,-1),[{...search,tools:[read]},call,result]);
  assert.match(input.at(-1)!.content, /The task deadline is 2026-12-22 19:37:09 UTC\./);
  assert.match(input.at(-1)!.content, /It is 2026-12-21 19:37:09 UTC\./);
});

test("no tool injection; reject conflicts, unknown requests and expired budgets", () => {
  const body = { model, input: [] };
  assert.equal(utc(now), "2026-12-21 19:37:09 UTC");
  assert.equal(astraRequest(body, deadline, now).tools, undefined);
  for (const change of [
    { model: "other" }, { input: [{ type: "configuration_update" }] }, { store: true },
    { reasoning: "high" }, { reasoning: { experimental: 1 } }, { tools: [null] }, { tools: null },
    { include: "reasoning" }, { include: [0] }, { tools: [{}] }, { background: "true" }, { store: "yes" },
    { input: [{ type: "additional_tools", tools: [{ type: "clock" }] }] },
    { input: [{ type: "tool_search_output", tools: {} }] },
    { tools: [{type:"clock"}] }, { tools: [{type:"namespace",name:"clock"}] },
    { reasoning:{experimental:{persistent:{deadline:"24h"}}} }, { previous_response_id: "r" },
  ]) assert.throws(()=>astraRequest({...body,...change}, deadline, now));
  for (const end of [now, now-1, NaN, Infinity]) assert.throws(()=>astraRequest(body,end,now));
});
