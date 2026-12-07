// OpenAI 兼容接口的公共小工具。
// 本机模型服务（Ollama / LM Studio）没有密钥：没填密钥时不要发空的 Authorization 头，
// 否则部分服务会 401。所有直连接口的地方都走这里，别各写一份。

/** 只有填了密钥才带 Authorization */
export function authHeaders(apiKey?: string): Record<string, string> {
  const key = (apiKey ?? '').trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/** 是不是本机地址（Ollama / LM Studio 这类服务都在本机回环上） */
export function isLocalEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const h = new URL(baseUrl).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}
