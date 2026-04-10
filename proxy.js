const express = require('express');
const { Readable } = require('stream');
const { fetch } = require('undici');

const app = express();
app.use(express.json({ limit: '50mb' }));
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// ============ 配置 ============
const CONFIG = {
  chat: {
    base_url: 'https://api.modelarts-maas.com/anthropic',
    api_key: 'xxxxx',        // 填你的Key
    model: 'qwen3-coder-480b-a35b-instruct',
    protocol: 'openai',   // ← 新增：上游实际使用的协议，'openai' 或 'anthropic'
  },
  embedding: {
    base_url: 'https://api.siliconflow.cn/v1/embeddings',
    api_key: 'xxxxx',        // 填你的embedding模型Key，只是玩玩推荐硅基流动，免费
    model: 'BAAI/bge-m3',
  }
};
const PORT = 9001;
// ==============================


// ============ Anthropic → OpenAI ============

function anthropicReqToOpenAI(body) {
  const messages = [];
  if (body.system) {
    const text = Array.isArray(body.system)
      ? body.system.filter(b => b.type === 'text').map(b => b.text).join('')
      : body.system;
    messages.push({ role: 'system', content: text });
  }
  for (const msg of (body.messages || [])) {
    let content = msg.content;
    if (Array.isArray(content)) {
      content = content.filter(b => b.type === 'text').map(b => b.text).join('');
    }
    messages.push({ role: msg.role, content });
  }
  const result = { model: body.model, messages, stream: body.stream ?? false };
  if (body.max_tokens)     result.max_tokens = body.max_tokens;
  if (body.temperature)    result.temperature = body.temperature;
  if (body.top_p)          result.top_p = body.top_p;
  if (body.stop_sequences) result.stop = body.stop_sequences;
  return result;
}

function openAIRespToAnthropic(openaiBody, originalModel) {
  const choice = openaiBody.choices?.[0];
  const stopReasonMap = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use' };
  return {
    id: openaiBody.id?.replace('chatcmpl-', 'msg_') ?? `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: originalModel,
    content: [{ type: 'text', text: choice?.message?.content ?? '' }],
    stop_reason: stopReasonMap[choice?.finish_reason] ?? 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: openaiBody.usage?.prompt_tokens ?? 0,
      output_tokens: openaiBody.usage?.completion_tokens ?? 0,
    },
  };
}

// OpenAI SSE → Anthropic SSE
async function streamOpenAIToAnthropic(openaiStream, res, originalModel) {
  const msgId = `msg_${Date.now()}`;
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  send('message_start', {
    type: 'message_start',
    message: { id: msgId, type: 'message', role: 'assistant', model: originalModel, content: [], usage: { input_tokens: 0, output_tokens: 0 } },
  });
  send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  send('ping', { type: 'ping' });

  let outputTokens = 0;
  let buffer = '';
  const reader = openaiStream.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const raw = line.slice(6).trim();
        if (raw === '[DONE]') continue;
        let chunk;
        try { chunk = JSON.parse(raw); } catch { continue; }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (delta) {
          outputTokens++;
          send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } });
        }
        const finishReason = chunk.choices?.[0]?.finish_reason;
        if (finishReason) {
          const stopReasonMap = { stop: 'end_turn', length: 'max_tokens' };
          send('content_block_stop', { type: 'content_block_stop', index: 0 });
          send('message_delta', { type: 'message_delta', delta: { stop_reason: stopReasonMap[finishReason] ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: outputTokens } });
          send('message_stop', { type: 'message_stop' });
        }
      }
    }
  } finally {
    reader.releaseLock();
    res.end();
  }
}


// ============ OpenAI → Anthropic ============

function openAIReqToAnthropic(body) {
  const messages = body.messages || [];
  const systemMsg = messages.find(m => m.role === 'system');
  const otherMsgs = messages.filter(m => m.role !== 'system');
  const result = {
    model: body.model,
    messages: otherMsgs.map(m => ({
      role: m.role,
      content: typeof m.content === 'string'
        ? [{ type: 'text', text: m.content }]
        : m.content,
    })),
    stream: body.stream ?? false,
  };
  if (systemMsg)      result.system = systemMsg.content;
  if (body.max_tokens) result.max_tokens = body.max_tokens;
  if (body.temperature) result.temperature = body.temperature;
  if (body.top_p)      result.top_p = body.top_p;
  if (body.stop)       result.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  return result;
}

function anthropicRespToOpenAI(anthropicBody) {
  const text = anthropicBody.content?.find(b => b.type === 'text')?.text ?? '';
  const stopReasonMap = { end_turn: 'stop', max_tokens: 'length', tool_use: 'tool_calls' };
  return {
    id: anthropicBody.id?.replace('msg_', 'chatcmpl-') ?? `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: anthropicBody.model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: text },
      finish_reason: stopReasonMap[anthropicBody.stop_reason] ?? 'stop',
    }],
    usage: {
      prompt_tokens: anthropicBody.usage?.input_tokens ?? 0,
      completion_tokens: anthropicBody.usage?.output_tokens ?? 0,
      total_tokens: (anthropicBody.usage?.input_tokens ?? 0) + (anthropicBody.usage?.output_tokens ?? 0),
    },
  };
}

// Anthropic SSE → OpenAI SSE
async function streamAnthropicToOpenAI(anthropicStream, res) {
  const completionId = `chatcmpl-${Date.now()}`;
  let buffer = '';
  const reader = anthropicStream.getReader();
  const decoder = new TextDecoder();

  // 发送 OpenAI 流式格式的 role 首包
  const firstChunk = { id: completionId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: CONFIG.chat.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] };
  res.write(`data: ${JSON.stringify(firstChunk)}\n\n`);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        let event;
        try { event = JSON.parse(line.slice(6).trim()); } catch { continue; }

        if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
          const chunk = { id: completionId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: CONFIG.chat.model, choices: [{ index: 0, delta: { content: event.delta.text }, finish_reason: null }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        if (event.type === 'message_delta' && event.delta?.stop_reason) {
          const stopReasonMap = { end_turn: 'stop', max_tokens: 'length' };
          const chunk = { id: completionId, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: CONFIG.chat.model, choices: [{ index: 0, delta: {}, finish_reason: stopReasonMap[event.delta.stop_reason] ?? 'stop' }] };
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          res.write('data: [DONE]\n\n');
        }
      }
    }
  } finally {
    reader.releaseLock();
    res.end();
  }
}


// ============ 路由 ============

app.get('/config', (req, res) => res.json(CONFIG));

// Embedding 转发
app.all(['/v1/embeddings', '/v1/embeddings/*path'], async (req, res) => {
  const targetUrl = `${CONFIG.embedding.base_url}${req.path.replace('/v1/embeddings', '')}`;
  const body = req.body ? { ...req.body, model: CONFIG.embedding.model } : undefined;
  console.log(`[Embedding] ${req.method} ${targetUrl}`);
  try {
    const response = await fetch(targetUrl, {
      method: req.method,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${CONFIG.embedding.api_key}` },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(body),
    });
    res.status(response.status);
    for (const [key, value] of response.headers) {
      if (key.toLowerCase() === 'content-length') continue;
      res.setHeader(key, value);
    }
    res.json(await response.json());
  } catch (err) {
    res.status(500).json({ error: err.message, detail: String(err.cause) });
  }
});

// 对话模型转发（兜底）
app.all('/*path', async (req, res) => {
  const upstreamProtocol = CONFIG.chat.protocol; // 'openai' | 'anthropic'
  const clientProtocol = req.path === '/v1/messages' ? 'anthropic' : 'openai';

  const originalModel = req.body?.model ?? CONFIG.chat.model;
  const isStream = req.body?.stream === true;

  // ① 构造上游请求体（统一成上游协议格式）
  let upstreamBody;
  let upstreamPath;

  if (upstreamProtocol === 'openai') {
    upstreamPath = '/v1/chat/completions';
    upstreamBody = clientProtocol === 'anthropic'
      ? anthropicReqToOpenAI(req.body)    // Anthropic入站 → OpenAI出站
      : { ...req.body };                  // OpenAI入站 → OpenAI出站（原样）
  } else {
    // upstreamProtocol === 'anthropic'
    upstreamPath = '/v1/messages';
    upstreamBody = clientProtocol === 'openai'
      ? openAIReqToAnthropic(req.body)    // OpenAI入站 → Anthropic出站
      : { ...req.body };                  // Anthropic入站 → Anthropic出站（原样）
  }

  upstreamBody.model = CONFIG.chat.model; // 强制覆盖为配置中的模型名
  const targetUrl = `${CONFIG.chat.base_url}${upstreamPath}`;

  console.log(`[Chat] ${clientProtocol}→${upstreamProtocol} | ${req.path} → ${targetUrl} | stream=${isStream}`);

  try {
    const response = await fetch(targetUrl, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${CONFIG.chat.api_key}`,
        'Accept-Encoding': 'identity',
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(upstreamBody),
    });

    console.log(`[Chat] 上游响应: ${response.status}`);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[Chat] 上游错误(${response.status}): ${errText.substring(0, 300)}`);
      return res.status(response.status).json({ error: `上游服务错误 ${response.status}`, detail: errText.substring(0, 500) });
    }

    // ② 构造下游响应（统一转回客户端协议格式）
    const needConvert = clientProtocol !== upstreamProtocol;

    if (!needConvert) {
      // 协议一致，原样透传
      res.status(response.status);
      const skip = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);
      for (const [key, value] of response.headers) {
        if (!skip.has(key.toLowerCase())) res.setHeader(key, value);
      }
      if (isStream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
      }
      Readable.fromWeb(response.body).pipe(res);

    } else if (clientProtocol === 'anthropic' && upstreamProtocol === 'openai') {
      // 客户端要 Anthropic 格式，上游返回 OpenAI 格式 → 转换回 Anthropic
      res.status(200);
      if (isStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        await streamOpenAIToAnthropic(response.body, res, originalModel);
      } else {
        const json = await response.json();
        res.json(openAIRespToAnthropic(json, originalModel));
      }

    } else {
      // 客户端要 OpenAI 格式，上游返回 Anthropic 格式 → 转换回 OpenAI
      res.status(200);
      if (isStream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        await streamAnthropicToOpenAI(response.body, res);
      } else {
        const json = await response.json();
        res.json(anthropicRespToOpenAI(json));
      }
    }

  } catch (err) {
    console.error('[Chat] 请求失败:', err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message, detail: String(err.cause) });
  }
});

app.listen(PORT, () => {
  console.log(`网关运行在 http://localhost:${PORT}`);
  console.log(`对话模型 → ${CONFIG.chat.base_url} [${CONFIG.chat.protocol}协议]`);
  console.log(`Embedding → ${CONFIG.embedding.base_url}`);
});