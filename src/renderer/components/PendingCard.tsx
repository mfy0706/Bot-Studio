import { useState } from 'react';
import { Button, Input, Select, Tag } from 'antd';
import { CheckOutlined, CloseOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import type { PendingItem } from '@shared/types';
import { useT } from '../i18n';

export function PendingCard({ item, onRespond }: { item: PendingItem; onRespond: (id: string, r: Record<string, unknown>) => void }) {
  const t = useT();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  // 建助手弹窗：选接口 / 模型（也能新建接口）
  const [profile, setProfile] = useState(item.type === 'approval' ? (item.setup?.defaultProfile ?? '') : '');
  const [model, setModel] = useState(item.type === 'approval' ? (item.setup?.defaultModel ?? '') : '');
  const [newUrl, setNewUrl] = useState('');
  const [newKey, setNewKey] = useState('');
  // 选项里没有我要的：勾「其他，自己写」，填的原话原样回给助手
  const [customOn, setCustomOn] = useState<Record<string, boolean>>({});
  const [customText, setCustomText] = useState<Record<string, string>>({});
  // 多个问题时像向导一样一次问一个
  const [step, setStep] = useState(0);
  const setup = item.type === 'approval' ? item.setup : undefined;
  const acceptPayload = () => {
    if (!setup) return { decision: 'accept' };
    const chosen = profile || setup.defaultProfile;
    return {
      decision: 'accept',
      setup: {
        profile: chosen,
        model,
        newBaseUrl: chosen === '__new__' ? newUrl : undefined,
        newApiKey: chosen === '__new__' ? newKey : undefined,
      },
    };
  };
  const kindLabel = { command: t('pending.command'), 'file-change': t('pending.file'), permissions: t('pending.permissions'), publish: t('pending.publish') } as Record<string, string>;

  if (item.type === 'approval') {
    return (
      <div className="pending-card">
        <div className="q-card q-card-approval">
          <div className="q-head">
            <QuestionCircleOutlined className="q-icon warn" />
            <span>{kindLabel[item.kind] ?? item.kind} · {t('pending.approval')}{item.ownerOnly ? t('pending.ownerOnly') : ''}</span>
          </div>
          <div className="q-body">
            <div>{item.reason}</div>
            {item.command && <pre className="cmd-pre">{item.command}</pre>}
            {item.path && <div className="muted">{t('pending.path')}：{item.path}</div>}
            {item.cwd && <div className="muted">{t('pending.cwd')}：{item.cwd}</div>}

            {setup && (
              <div className="setup-form">
                <div className="setup-row">
                  <span>用哪个接口</span>
                  <Select
                    size="small"
                    style={{ minWidth: 220 }}
                    value={profile || setup.defaultProfile}
                    onChange={setProfile}
                    options={[
                      ...setup.profiles.map((p) => ({ value: p.id, label: p.name })),
                      { value: '__new__', label: '+ 新建接口（填地址和密钥）' },
                    ]}
                  />
                </div>
                <div className="setup-row">
                  <span>用哪个模型</span>
                  <Input size="small" value={model} onChange={(e) => setModel(e.target.value)} placeholder="比如 glm-4.7-flash / deepseek-chat" />
                </div>
                {(profile || setup.defaultProfile) === '__new__' && (
                  <>
                    <Input size="small" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="新接口地址，以 http 开头" />
                    <Input.Password size="small" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="新接口的密钥" />
                    <div className="field-hint">填完会存成一条新接口并切过去，以后能复用。</div>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="q-footer">
            <span className="q-hint">{t('pending.answerInline')}</span>
            <span className="q-spacer" />
            <Button danger icon={<CloseOutlined />} onClick={() => onRespond(item.requestId, { decision: 'decline' })}>{t('pending.deny')}</Button>
            <Button type="primary" icon={<CheckOutlined />} onClick={() => onRespond(item.requestId, acceptPayload())}>{t('pending.allow')}</Button>
          </div>
        </div>
      </div>
    );
  }

  const submitAnswers = () => {
    const payload: Record<string, string[]> = {};
    for (const q of item.questions) {
      const typed = (customText[q.id] ?? '').trim();
      if (customOn[q.id] && !q.multi) payload[q.id] = typed ? [typed] : [];
      else payload[q.id] = [...(answers[q.id] ?? []), ...(customOn[q.id] && typed ? [typed] : [])];
    }
    onRespond(item.requestId, { answers: payload });
  };
  const customBlank = item.questions.some((q) => customOn[q.id] && !(customText[q.id] ?? '').trim());
  const total = item.questions.length;
  const current = item.questions[Math.min(step, total - 1)];
  const isLast = step >= total - 1;
  const blankHere = customOn[current.id] && !(customText[current.id] ?? '').trim();
  const advance = () => {
    if (isLast) submitAnswers();
    else setStep((s) => s + 1);
  };

  return (
    <div className="pending-card">
      <div className="q-card">
        <div className="q-head">
          <QuestionCircleOutlined className="q-icon" />
          <span>{t('pending.asking')}{item.ownerOnly ? t('pending.onlyYou') : ''}</span>
          {total > 1 && <Tag color="purple">{step + 1} / {total}</Tag>}
        </div>
        <div className="q-text">{current.header && <Tag>{current.header}</Tag>}{current.question}</div>
        {current.options?.length ? (
          current.multi ? (
            <>
              {current.options.map((o) => {
                const sel = (answers[current.id] ?? []).includes(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    className={`opt-card ${sel ? 'sel' : ''}`}
                    onClick={() => {
                      const cur = answers[current.id] ?? [];
                      setAnswers((a) => ({ ...a, [current.id]: sel ? cur.filter((x) => x !== o.label) : [...cur, o.label] }));
                    }}
                  >
                    <span className="opt-check">{sel && <CheckOutlined />}</span>
                    <span className="opt-main">
                      <span className="opt-label">{o.label}</span>
                      {o.description && <span className="opt-desc">{o.description}</span>}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className={`opt-card ${customOn[current.id] ? 'sel' : ''}`}
                onClick={() => setCustomOn((c) => ({ ...c, [current.id]: !c[current.id] }))}
              >
                <span className="opt-check">{customOn[current.id] && <CheckOutlined />}</span>
                <span className="opt-main">
                  <span className="opt-label">{t('pending.customOption')}</span>
                  <span className="opt-desc">{t('pending.customHint')}</span>
                </span>
              </button>
              {customOn[current.id] && (
                <Input autoFocus placeholder={t('pending.customPh')} value={customText[current.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [current.id]: e.target.value }))} />
              )}
            </>
          ) : (
            <>
              {current.options.map((o) => {
                const sel = !customOn[current.id] && (answers[current.id]?.[0] ?? current.recommended) === o.label;
                const reco = current.recommended === o.label;
                return (
                  <button
                    key={o.label}
                    type="button"
                    className={`opt-card ${sel ? 'sel' : ''}`}
                    onClick={() => {
                      setCustomOn((c) => ({ ...c, [current.id]: false }));
                      setAnswers((a) => ({ ...a, [current.id]: [o.label] }));
                    }}
                  >
                    <span className="opt-radio" />
                    <span className="opt-main">
                      <span className="opt-label">{o.label}{reco && <span className="opt-reco">{t('pending.recommended')}</span>}</span>
                      {o.description && <span className="opt-desc">{o.description}</span>}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className={`opt-card ${customOn[current.id] ? 'sel' : ''}`}
                onClick={() => {
                  setCustomOn((c) => ({ ...c, [current.id]: !c[current.id] }));
                  setAnswers((a) => ({ ...a, [current.id]: [] }));
                }}
              >
                <span className="opt-radio" />
                <span className="opt-main">
                  <span className="opt-label">{t('pending.customOption')}</span>
                  <span className="opt-desc">{t('pending.customHint')}</span>
                </span>
              </button>
              {customOn[current.id] && (
                <Input autoFocus placeholder={t('pending.customPh')} value={customText[current.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [current.id]: e.target.value }))} />
              )}
            </>
          )
        ) : (
          <Input placeholder={current.recommended ? `${t('pending.recommended')}：${current.recommended}` : t('pending.answerPh')} defaultValue={current.recommended} onChange={(e) => setAnswers((a) => ({ ...a, [current.id]: [e.target.value] }))} />
        )}
        <div className="q-footer">
          <Button
            type="primary"
            icon={<CheckOutlined />}
            disabled={customBlank || blankHere}
            onClick={advance}
          >
            {isLast ? t('pending.okConfirm') : t('pending.next')}
          </Button>
          <span className="q-hint">{t('pending.answerInline')}</span>
          <span className="q-spacer" />
          {step > 0 && <Button onClick={() => setStep((s) => s - 1)}>{t('pending.prev')}</Button>}
          <Button onClick={() => onRespond(item.requestId, { skip: true })}>{t('pending.skip')}</Button>
        </div>
      </div>
    </div>
  );
}
