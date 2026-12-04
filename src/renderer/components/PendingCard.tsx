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

  return (
    <div className="pending-card">
      <Alert
        type="info"
        showIcon
        message={`${t('pending.asking')}${item.ownerOnly ? t('pending.onlyYou') : ''}`}
        description={
          <div className="pending-body">
            {item.questions.map((q) => (
              <div key={q.id} className="question">
                <div className="q-text">{q.header && <Tag>{q.header}</Tag>}{q.question}</div>
                {q.options?.length ? (
                  q.multi ? (
                    <>
                      <Checkbox.Group options={q.options.map((o) => ({ label: o.label, value: o.label }))} value={answers[q.id] ?? []} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v as string[] }))} />
                      <Checkbox checked={!!customOn[q.id]} onChange={(e) => setCustomOn((c) => ({ ...c, [q.id]: e.target.checked }))}>{t('pending.customOption')}</Checkbox>
                      {customOn[q.id] && (
                        <Input placeholder={t('pending.customPh')} value={customText[q.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [q.id]: e.target.value }))} />
                      )}
                    </>
                  ) : (
                    <>
                      <Radio.Group
                        value={customOn[q.id] ? '__custom__' : (answers[q.id]?.[0] ?? q.recommended)}
                        onChange={(e) => {
                          const v = String(e.target.value);
                          if (v === '__custom__') {
                            setCustomOn((c) => ({ ...c, [q.id]: true }));
                            setAnswers((a) => ({ ...a, [q.id]: [] }));
                          } else {
                            setCustomOn((c) => ({ ...c, [q.id]: false }));
                            setAnswers((a) => ({ ...a, [q.id]: [v] }));
                          }
                        }}
                      >
                        {q.options.map((o) => <Radio key={o.label} value={o.label}>{o.label}{o.description && <span className="muted"> — {o.description}</span>}</Radio>)}
                        <Radio value="__custom__">{t('pending.customOption')}</Radio>
                      </Radio.Group>
                      {customOn[q.id] && (
                        <Input autoFocus placeholder={t('pending.customPh')} value={customText[q.id] ?? ''} onChange={(e) => setCustomText((c) => ({ ...c, [q.id]: e.target.value }))} />
                      )}
                    </>
                  )
                ) : (
                  <Input placeholder={q.recommended ? `${t('pending.recommended')}：${q.recommended}` : t('pending.answerPh')} defaultValue={q.recommended} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: [e.target.value] }))} />
                )}
              </div>
            ))}
          </div>
        }
      />
      <Space className="pending-actions">
        <Button onClick={() => onRespond(item.requestId, { skip: true })}>{t('pending.skip')}</Button>
        <Button type="primary" disabled={customBlank} onClick={submitAnswers}>{t('pending.submit')}</Button>
      </Space>
    </div>
  );
}
