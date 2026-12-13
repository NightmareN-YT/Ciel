'use strict';
// Chat requests: Ciel's message format <-> llama-server's OpenAI-compatible streaming API.

function toOpenAi(m) {
  if (!m.images?.length) return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: [
      { type: 'text', text: m.content || '' },
      ...m.images.map((b) => ({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b } })),
    ],
  };
}

// Chunks sent to the UI: { message: { content, thinking }, done }, ending with
// { done: true, eval_count, eval_duration (ns), prompt_eval_count }.
module.exports = function createChat(env, runtime) {
  async function chat(body, send, signal) {
    const o = body.options || {};
    const s = await runtime.ensure(body.model, +o.num_ctx || env.ctxDefault());
    runtime.clearIdle();
    try {
      const req = {
        model: body.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: body.messages.map(toOpenAi),
        temperature: o.temperature,
        top_p: o.top_p,
        top_k: o.top_k,
        presence_penalty: o.presence_penalty,
        chat_template_kwargs: { enable_thinking: body.think !== false },
      };
      const t0 = Date.now();
      const res = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
        signal,
      });
      if (!res.ok) {
        const t = await res.text();
        let msg = t;
        try { msg = JSON.parse(t).error?.message || t; } catch {}
        if (/mmproj|image input/i.test(msg)) {
          msg = 'This model has no vision file. Download its mmproj file from the model page (Models → Browse and download).';
        }
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let usage = null;
      let timings = null;
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let j;
          try { j = JSON.parse(payload); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage;
          if (j.timings) timings = j.timings;
          const d = j.choices?.[0]?.delta;
          if (!d) continue;
          if (d.reasoning_content) {
            n++;
            send({ message: { role: 'assistant', content: '', thinking: d.reasoning_content }, done: false });
          }
          if (d.content) {
            n++;
            send({ message: { role: 'assistant', content: d.content }, done: false });
          }
        }
      }
      const ms = timings?.predicted_ms ?? Date.now() - t0;
      send({
        done: true,
        message: { role: 'assistant', content: '' },
        eval_count: usage?.completion_tokens ?? timings?.predicted_n ?? n,
        eval_duration: ms * 1e6,
        prompt_eval_count: usage?.prompt_tokens ?? timings?.prompt_n,
      });
    } finally {
      runtime.scheduleIdle(body.keepAlive);
    }
  }
  return { chat };
};
