// 联网检索工具的单测：不发真实请求，用假 fetch 验证解析与安全边界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubSearch, fetchReadableText } from './webTools.js';

test('GitHub 检索：解析仓库信息', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        items: [
          { full_name: 'a/b', html_url: 'https://github.com/a/b', stargazers_count: 123, language: 'Go', license: { spdx_id: 'MIT' }, description: '示例', updated_at: '2026-01-01' },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;
  try {
    const hits = await githubSearch('tower defense', 3);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].fullName, 'a/b');
    assert.equal(hits[0].stars, 123);
    assert.equal(hits[0].license, 'MIT');
  } finally {
    globalThis.fetch = orig;
  }
});

test('网页抓取：HTML 去标签，且拒绝本机/内网地址', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('<html><style>.x{}</style><body>Hello <b>World</b></body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    })) as unknown as typeof fetch;
  try {
    const text = await fetchReadableText('https://example.com/x');
    assert.match(text, /Hello World/);
    assert.doesNotMatch(text, /<b>/);
    await assert.rejects(() => fetchReadableText('http://127.0.0.1/secret'), /内网|本机/);
    await assert.rejects(() => fetchReadableText('file:///etc/passwd'), /http\/https/);
  } finally {
    globalThis.fetch = orig;
  }
});
