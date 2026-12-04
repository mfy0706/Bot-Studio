import { useState } from 'react';
import { Alert, Button, Checkbox, Input, Radio, Select, Space, Tag } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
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
        <Alert
          type={item.ownerOnly ? 'error' : 'warning'}
          showIcon
          message={`${kindLabel[item.kind] ?? item.kind} · ${t('pending.approval')}${item.ownerOnly ? t('pending.ownerOnly') : ''}`}
          description={
            <div className="pending-body">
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
          }
        />
        <Space className="pending-actions">
          <Button danger icon={<CloseOutlined />} onClick={() => onRespond(item.requestId, { decision: 'decline' })}>{t('pending.deny')}</Button>
          <Button type="primary" icon={<CheckOutlined />} onClick={() => onRespond(item.requestId, acceptPayload())}>{t('pending.allow')}</Button>
        </Space>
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

  return (
    <div className="pending-card">
      <Alert
        type="info"
        showIcon
        message={`${t('pending.asking')}${item.ownerOnly ? t('pending.onlyYou') : ''}`}
        description={
          <div className="pending-body">
            {total > 1 && (
              <div className="question-progress">
                <Tag color="purple">{step + 1} / {total}</Tag>
                <span className="muted">{t('pending.oneByOne')}</span>
              </div>
            )}
            <div className="question">
              <div className="q-text">{current.header && <Tag>{current.header}</Tag>}{current.question}</div>
              {current.options?.length ? (
                current.multi ? (
                  <>
                    <Checkbox.Group options={current.options.map((o) => ({ label: o.label, value: o.label }))} value={answers[current.id] ?? []} onChange={(v) => setAnswers((a) => ({ ...a, [current.id]: v as string[] }))} />
                    <Checkbox checked={!!customOn[current.id]} onChange={(e) => setCustomOn((c) => ({ ...c, [current.id]: e.target.checked }))}>{t('pending.customOption')}</Checkbox>
                    {customOn[current.id] && (
                      <Input placeholder={t('pending.customPh')} value={customText[current.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [current.id]: e.target.value }))} />
                    )}
                  </>
                ) : (
                  <>
                    <Radio.Group
                      value={customOn[current.id] ? '__custom__' : (answers[current.id]?.[0] ?? current.recommended)}
                      onChange={(e) => {
                        const v = String(e.target.value);
                        if (v === '__custom__') {
                          setCustomOn((c) => ({ ...c, [current.id]: true }));
                          setAnswers((a) => ({ ...a, [current.id]: [] }));
                        } else {
                          setCustomOn((c) => ({ ...c, [current.id]: false }));
                          setAnswers((a) => ({ ...a, [current.id]: [v] }));
                        }
                      }}
                    >
                      {current.options.map((o) => <Radio key={o.label} value={o.label}>{o.label}{o.description && <span className="muted"> — {o.description}</span>}</Radio>)}
                      <Radio value="__custom__">{t('pending.customOption')}</Radio>
                    </Radio.Group>
                    {customOn[current.id] && (
                      <Input autoFocus placeholder={t('pending.customPh')} value={customText[current.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [current.id]: e.target.value }))} />
                    )}
                  </>
                )
              ) : (
                <Input placeholder={current.recommended ? `${t('pending.recommended')}：${current.recommended}` : t('pending.answerPh')} defaultValue={current.recommended} onChange={(e) => setAnswers((a) => ({ ...a, [current.id]: [e.target.value] }))} />
              )}
            </div>
          </div>
        }
      />
      <Space className="pending-actions">
        <Button onClick={() => onRespond(item.requestId, { skip: true })}>{t('pending.skip')}</Button>
        {step > 0 && <Button onClick={() => setStep((s) => s - 1)}>{t('pending.prev')}</Button>}
        {isLast ? (
          <Button type="primary" disabled={customBlank} onClick={submitAnswers}>{t('pending.submit')}</Button>
        ) : (
          <Button type="primary" disabled={blankHere} onClick={() => setStep((s) => s + 1)}>{t('pending.next')}</Button>
        )}
      </Space>
    </div>
  );
}
