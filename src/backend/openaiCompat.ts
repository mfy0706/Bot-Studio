// OpenAI 兼容接口的公共小工具。
// 本机模型服务（Ollama / LM Studio）没有密钥：没填密钥时不要发空的 Authorization 头，
// 否则部分服务会 401。所有直连接口的地方都走这里，别各写一份。

/** 只有填了密钥才带 Authorization */
export function authHeaders(apiKey?: string): Record<string, string> {
  const key = (apiKey ?? '').trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}
