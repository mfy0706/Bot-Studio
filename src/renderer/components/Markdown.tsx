// 助手输出的 Markdown 渲染：标题/列表/表格/加粗/行内代码/代码块（带语言与复制）/链接/引用/图片（点击预览）。
// 代码块走自定义渲染，mermaid 交给 MermaidCard；其余交给 react-markdown + remark-gfm。
import { memo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { Image as AntImage } from 'antd';
import { MermaidCard } from './MermaidCard';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-head">
        <span>{lang || 'text'}</span>
        <button
          className="md-copy"
          onClick={() => void copyText(text).then((ok) => {
            if (!ok) return;
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })}
        >
          {done ? <CheckOutlined /> : <CopyOutlined />}
          <span>{done ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="code">{text}</pre>
    </div>
  );
}

// memo：输入框每敲一个字都会重渲染聊天列表，文字没变的消息直接跳过，
// 不再重复跑 react-markdown 解析（这是输入框卡顿的大头）。
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
          ),
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const lang = /language-([\w+-]+)/.exec(className ?? '')?.[1] ?? '';
            const raw = String(children ?? '').replace(/\n$/, '');
            if (lang === 'mermaid') return <MermaidCard code={raw} />;
            if (!className && !raw.includes('\n')) return <code className="md-inline-code">{children}</code>;
            return <CodeBlock lang={lang} text={raw} />;
          },
          table: ({ children }) => <div className="md-table-wrap"><table>{children}</table></div>,
          img: ({ src, alt }) => {
            const s = typeof src === 'string' ? src : undefined;
            if (!s) return null;
            // antd Image 自带点击预览（lightbox）
            return <AntImage className="md-img" src={s} alt={alt ?? ''} />;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
