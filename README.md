# LLM 统一转发代理

## 项目简介
这是一个专为大模型编码场景设计的统一转发代理服务，适用于所有编码相关的大模型调用场景，以及本地需要与大模型对话的场景。
通过使用本代理，你可以统一管理所有大模型的调用配置，避免在切换不同大模型服务商/模型时，需要霰弹式修改各个项目中的模型配置。

## 核心特性
- ✅ 统一接口：所有大模型调用通过同一个代理入口，对外提供兼容 OpenAI 格式的 API
- ✅ 多模型支持：支持接入 OpenAI、Anthropic、DeepSeek、Qwen 等主流大模型服务商
- ✅ 一键切换：切换模型只需要修改代理配置，无需修改业务项目代码
- ✅ 配置管理：集中管理所有大模型的 API Key、Endpoint、模型参数等配置
- ✅ 调用日志：统一记录所有大模型的调用请求、响应、耗时等信息
- ✅ 流量控制：支持配置请求速率限制、超时时间、重试策略

## 快速开始

### 1. 配置模型
直接编辑 `proxy.js` 文件，修改第16-27行的 `CONFIG` 对象即可：
```javascript
// ============ 所有模型配置集中在这里 ============
const CONFIG = {
  chat: {
    base_url: 'https://ark.cn-beijing.volces.com/api/coding', // 对话模型接口地址
    api_key: 'your-api-key',        // 填你的对话模型API Key
    model: 'ark-code-latest',       // 填你的对话模型名称
  },
  embedding: {
    base_url: 'https://api.siliconflow.cn/v1/embeddings', // Embedding模型接口地址
    api_key: 'your-embedding-key',  // 填你的Embedding模型API Key
    model: 'BAAI/bge-m3',           // Embedding模型名称
  }
};
// ================================================
```

### 2. 启动服务
```bash
# 安装依赖
npm install

# 启动服务
node proxy.js
# 或者使用npm start（需要先配置package.json的scripts）
npm start
```

### 3. 使用代理
在你的编码工具/项目中，将大模型 API 地址配置为代理地址即可：
```
API Base URL: http://localhost:9001
API Key: 任意值（实际密钥在代理配置中统一管理）
```

代理会自动把所有请求转发到你配置的模型，并且强制使用你配置的model参数，不需要在客户端修改。

## 支持的工具场景
- 🛠️ Claude Code / Cursor / Windsurf 等 AI 编码 IDE
- 🚀 本地开发的 AI 应用、代码生成工具
- 📚 各类需要调用大模型的脚本、自动化任务
- 🔧 团队内统一的大模型调用入口

## 切换模型示例
比如原来使用火山引擎代码模型，现在想切换到 DeepSeek Coder：
1. 只需要修改 `proxy.js` 中 `CONFIG.chat` 对应的 `base_url`、`api_key`、`model` 字段即可
2. 重启代理服务即可，所有接入代理的项目/工具都会自动使用新模型，无需修改任何其他配置

## License
MIT