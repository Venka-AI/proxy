const express = require('express');
const { Readable } = require('stream');
const {fetch, ProxyAgent, setGlobalDispatcher} = require('undici');
// setGlobalDispatcher(new ProxyAgent({
//   uri: 'http://xxxx@xxxx.com:8080', // 这里填你要配的代理，如果你们公司有要求
//   connect: {
//     rejectUnauthorized: false
//   }
// }));
const app = express();
app.use(express.json({ limit: '50mb' }));

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// ============ 所有模型配置集中在这里 ============
const CONFIG = {
  chat: {
    base_url: 'https://ark.cn-beijing.volces.com/api/coding',
    api_key: '',        // 填你的Key
    model: 'ark-code-latest',          // 填你的coding plan模型名称
  },
  embedding: {
    base_url: 'https://api.siliconflow.cn/v1/embeddings',
    api_key: '',        // 填你的embedding模型Key，只是玩玩推荐硅基流动，免费
    model: 'BAAI/bge-m3',
  }
};
// ================================================

const PORT = 9001;

// 配置接口：Python启动时来拿
app.get('/config', (req, res) => {
  res.json(CONFIG);
});

// Embedding转发（优先匹配，放在通用路由前面）
app.all(['/v1/embeddings', '/v1/embeddings/*path'], async (req, res) => {
  const targetUrl = `${CONFIG.embedding.base_url}${req.path.replace('/v1/embeddings', '')}`;
  
  // 强制替换model为配置的embedding模型
  const body = req.body ? { ...req.body, model: CONFIG.embedding.model } : undefined;
  console.log(`转发对话请求: ${req.method} ${targetUrl}, model强制为: ${CONFIG.chat.model}, body为: ${body ? JSON.stringify(body).substring(0, 200) : 'empty'}`);  
  try {
    const response = await fetch(targetUrl, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${CONFIG.embedding.api_key}`,
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(body)
    });
    res.status(response.status);
    for (const [key, value] of response.headers) {
      // 跳过 content-length，避免截断
      if (key.toLowerCase() === 'content-length') continue;
      res.setHeader(key, value);
    }
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream')) {
      Readable.fromWeb(response.body).pipe(res);
    } else {
      const data = await response.json();
      res.json(data);
      console.log(console.log('响应内容:', JSON.stringify(data).substring(0, 200)))
    }
  } catch (err) {
    console.error('Embedding请求失败:', err.message);
    console.error('错误详情:', err.cause);
    res.status(500).json({ error: err.message, detail: String(err.cause) });
  }
});

// 对话模型转发（兜底所有其他请求）
app.all('/*path', async (req, res) => {
  const targetUrl = `${CONFIG.chat.base_url}${req.path}`;
  const body = req.body ? { ...req.body, model: CONFIG.chat.model } : undefined;
  const isStream = body && body.stream === true;
  
  console.log(`转发对话请求: ${req.method} ${targetUrl}, stream=${isStream}`);
  
  try {
    const response = await fetch(targetUrl, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${CONFIG.chat.api_key}`,
        'Accept': isStream ? 'text/event-stream' : 'application/json',
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(body)
    });

    console.log(`上游响应状态: ${response.status}, content-type: ${response.headers.get('content-type')}`);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`上游错误: ${errText.substring(0, 200)}`);
      return res.status(response.status).json({
        error: `上游服务错误 ${response.status}`,
        detail: errText.substring(0, 500)
      });
    }

    res.status(response.status);
    for (const [key, value] of response.headers) {
      // 跳过会导致问题的headers
      if (['content-encoding', 'content-length', 'transfer-encoding'].includes(key.toLowerCase())) continue;
      res.setHeader(key, value);
    }

    if (isStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
    }

    Readable.fromWeb(response.body).pipe(res);

  } catch (err) {
    console.error('请求失败:', err.message);
    res.status(500).json({ error: err.message, detail: String(err.cause) });
  }
});

app.listen(PORT, () => {
  console.log(`网关运行在 http://localhost:${PORT}`);
  console.log(`对话模型 → ${CONFIG.chat.base_url}`);
  console.log(`Embedding → ${CONFIG.embedding.base_url}`);
  console.log(`配置接口 → http://localhost:${PORT}/config`);
});