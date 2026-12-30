// Only in the disposable server's copy of Pi's built-in provider. No real
// credential, model call or change to the plugin being tested.
export function offline(provider) {
  let count = 0;
  let first;
  async function respond(_url, options) {
    const body = JSON.parse(options.body);
    const n = ++count;
    const declarations = [...(body.tools ?? []), ...body.input.flatMap(i => i.tools ?? [])];
    const clocks = declarations.filter(t => t.type === "namespace" && t.name === "clock");
    const prompt = body.input.at(-1)?.content;
    const deadline = typeof prompt === "string" ? prompt.match(/The task deadline is (.* UTC)\./)?.[1] : undefined;
    const signed = clocks.length === 1 && clocks[0].tools.length === 2 && deadline &&
      body.reasoning?.effort === "disabled" && !body.reasoning.experimental;
    const ordinary = !deadline && body.reasoning?.effort !== "disabled" &&
      !declarations.some(t => t.type === "clock" || ["clock", "sleep", "curr_time", "persistent_check"].includes(t.name));
    const result = body.input.find(i => i.type === "function_call_output" && i.call_id === "call_1");
    if (n === 1) first = deadline;
    let text = "unexpected request " + n;
    if (n === 2 && signed && first === deadline && result && JSON.stringify(result.output).includes("UTC")) {
      text = "Clock verified";
    }
    if ((n === 1 || n === 4) && ordinary) text = "Ordinary turn verified";
    const call = signed && (n === 1 || n === 3);
    const id = "response_" + n;
    const item = call ? {
      type: "function_call", id: "fc_" + n, call_id: "call_" + n, name: n === 1 ? "curr_time" : "sleep",
      namespace: "clock", status: "completed", arguments: n === 1 ? "{}" : '{"duration_ms":60000}',
    } : {
      type: "message", id: "msg_" + n, role: "assistant", phase: "final_answer", status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    const events = [
      { type: "response.created", response: { id, status: "in_progress" } },
      { type: "response.output_item.done", item, output_index: 0 },
      { type: "response.completed", response: { id, status: "completed", output: [item] } },
    ];
    return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join(""), {
      headers: { "Content-Type": "text/event-stream" },
    });
  }
  return {
    ...provider,
    auth: { oauth: {
      ...provider.auth.oauth,
      login: async () => ({ type: "oauth", access: "fixture", refresh: "unused", expires: Date.now() + 3600000 }),
      toAuth: async () => ({ apiKey: "offline-fixture" }),
      refresh: async () => { throw Error("No refresh in an offline test"); },
    } },
    streamSimple: (model, context, options) => provider.streamSimple(model, context, { ...options, fetch: respond }),
    stream: (model, context, options) => provider.stream(model, context, { ...options, fetch: respond }),
  };
}
