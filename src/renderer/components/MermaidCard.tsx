import { useEffect, useId, useState } from 'react';
import { useT } from '../i18n';

/** Mermaid 代码卡片：预览 / 代码 / 复制 / 展开（按需加载 mermaid，渲染失败如实显示错误）。 */
export function MermaidCard({ code }: { code: string }) {
  const t = useT();
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [svg, setSvg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr(null);
    setSvg(null);
    void (async () => {
      try {
        const m = (await import('mermaid')).default;
        m.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
        const { svg: out } = await m.render(`mm${id}`, code);
        if (alive) setSvg(out);
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [code, id]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // 剪贴板不可用就算了
    }
  };

  return (
    <div className="mm-card">
      <div className="mm-head">
        <span className="title">{t('mm.mermaid')}</span>
        <button className={mode === 'preview' ? 'active' : ''} onClick={() => setMode('preview')}>{t('mm.preview')}</button>
        <button className={mode === 'code' ? 'active' : ''} onClick={() => setMode('code')}>{t('mm.code')}</button>
        <button onClick={() => void copy()}>{copied ? t('mm.copied') : t('mm.copy')}</button>
        <button onClick={() => setOpen((o) => !o)}>{open ? t('mm.collapse') : t('mm.expand')} {open ? '▾' : '▴'}</button>
      </div>
      <div className="mm-body" style={open ? { maxHeight: 'none' } : undefined}>
        {mode === 'code' ? <pre>{code}</pre> : err ? <div className="mm-err">{t('mm.err')}{err}</div> : svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="muted">…</span>}
      </div>
    </div>
  );
}
