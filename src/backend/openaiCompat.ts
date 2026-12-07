// OpenAI 兼容接口的公共小工具。
// 本机模型服务（Ollama / LM Studio）没有密钥：没填密钥时不要发空的 Authorization 头，
// 否则部分服务会 401。所有直连接口的地方都走这里，别各写一份。

/** 只有填了密钥才带 Authorization */
export function authHeaders(apiKey?: string): Record<string, string> {
  const key = (apiKey ?? '').trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/** 是不是"自己这边"的模型服务：本机回环，或局域网私有地址（Ollama 常跑在另一台机器上） */
export function isLocalEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '0.0.0.0' || host === '[::1]' || host === '::1') return true;
  if (/^127\./.test(host)) return true;
  // 局域网私有段：10.x / 172.16-31.x / 192.168.x
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const m = /^172\.(\d+)\./.exec(host);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
