// 首次使用向导：三步把"能跑起来"这件事做完，不让人先学概念。
// 1 选一个模型服务商（只填一个密钥）→ 2 给助手起名 → 3 说第一句话。
// 原则：每一步都能看到它在干什么；检查失败就如实说失败原因，不装作成功。
import { useState } from 'react';
import { Alert, App as AntApp, Button, Input, Select, Tag } from 'antd';
import { CheckCircleFilled, KeyOutlined, LoadingOutlined, RobotOutlined } from '@ant-design/icons';
import type { AgentConfig } from '@shared/types';
import { api, errorText } from '../api';
import { useT } from '../i18n';

interface Preset {
  id: string;
  name: string;
  baseUrl: string;
  /** 去这里拿密钥（只写域名，不编链接） */
  keyFrom: string;
  note: string;
}

const PRESETS: Preset[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', keyFrom: 'platform.deepseek.com', note: '便宜、中文好，新账号常有赠送额度' },
  { id: 'qwen', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyFrom: 'bailian.console.aliyun.com', note: '阿里云账号可直接开通' },
  { id: 'glm', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyFrom: 'bigmodel.cn', note: '有长期免费的 Flash 模型（限速，不限条数）' },
  { id: 'custom', name: '其他服务商（自己填地址）', baseUrl: '', keyFrom: '', note: '别人给了你一个以 http 开头的地址' },
];

export function OnboardingWizard({ onDone, onSkip }: { onDone: (agent: AgentConfig) => void; onSkip: () => void }) {
  const { message } = AntApp.useApp();
  const t = useT();
  const [step, setStep] = useState(1);
  const [preset, setPreset] = useState<Preset>(PRESETS[0]);
  const [baseUrl, setBaseUrl] = useState(PRESETS[0].baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState('我的助手');
  const [duty, setDuty] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [creating, setCreating] = useState(false);

  const pickPreset = (p: Preset) => {
    setPreset(p);
    setBaseUrl(p.baseUrl);
    setModels([]);
    setModel('');
    setCheckMsg(null);
  };

  const check = async () => {
    if (!baseUrl.trim()) {
      setCheckMsg({ ok: false, text: '先填接口地址（本机 Ollama 是 http://127.0.0.1:11434/v1）' });
      return;
    }
    setChecking(true);
    setCheckMsg(null);
    try {
      const r = await api.call<{ ok: boolean; models?: string[]; error?: string }>('providers.testDirect', { baseUrl, apiKey });
      if (r.ok && r.models?.length) {
        setModels(r.models);
        setModel(r.models[0]);
        setCheckMsg({ ok: true, text: `连上了，能用 ${r.models.length} 个模型` });
      } else {
        setCheckMsg({ ok: false, text: r.error ?? '没连上，但也没给原因' });
      }
    } catch (e) {
      setCheckMsg({ ok: false, text: errorText(e) });
    } finally {
      setChecking(false);
    }
  };

  const start = async () => {
    if (!name.trim()) return message.warning('给助手起个名字');
    if (!workspace.trim()) return message.warning('先选一个本地文件夹作为它的工作空间');
    setCreating(true);
    try {
      await api.call('settings.set', {
        directBaseUrl: baseUrl.trim(),
        directApiKey: apiKey.trim(),
        directModel: model,
        defaultProvider: 'direct',
        defaultModel: model,
      });
      const agent = await api.call<AgentConfig>('agents.create', {
        name: name.trim(),
        description: duty.trim() || undefined,
        provider: 'direct',
        model,
        access: 'ask',
        workspacePath: workspace.trim(),
      });
      // 第一句话：让助手自己介绍，同时验证整条链路是通的
      await api.call('chat.send', {
        recipientAgentIds: [agent.id],
        text: duty.trim() ? `你好，我叫你「${name.trim()}」。我要你帮我：${duty.trim()}。先用三句话说清你能做什么、怎么做。` : '你好。先用三句话说清你能做什么、怎么做。',
        expectsReply: true,
      });
      message.success('设置完成，正在让它回你第一句话');
      onDone(agent);
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="main onboard">
      <div className="onboard-wrap">
        <div className="onboard-steps">
          {[1, 2, 3].map((n) => (
            <div key={n} className={`onboard-dot ${step === n ? 'on' : ''} ${step > n ? 'done' : ''}`}>
              {step > n ? <CheckCircleFilled /> : n}
            </div>
          ))}
          <div className="onboard-step-label">
            第 {step} 步 · {step === 1 ? '接一个模型' : step === 2 ? '给助手起名' : '让它说句话'}
          </div>
        </div>

        {step === 1 && (
          <div className="onboard-body">
            <h2>先接一个模型</h2>
            <p className="onboard-sub">不用懂技术，选一个服务商，把它的密钥粘进来就行。密钥只存在你这台电脑上。</p>

            <div className="preset-grid">
              {PRESETS.map((p) => (
                <button key={p.id} className={`preset-card ${preset.id === p.id ? 'on' : ''}`} onClick={() => pickPreset(p)}>
                  <div className="preset-name">{p.name}</div>
                  <div className="preset-note">{p.note}</div>
                </button>
              ))}
            </div>

            <label className="onboard-label">接口地址</label>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="以 http 开头的那个地址" />

            <label className="onboard-label">
              密钥 {preset.keyFrom && <span className="onboard-hint">（在 {preset.keyFrom} 里创建）</span>}
            </label>
            <Input.Password value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="粘到这里；本机 Ollama / LM Studio 留空" prefix={<KeyOutlined />} />

            <div className="onboard-actions">
              <Button onClick={() => void check()} loading={checking} icon={checking ? <LoadingOutlined /> : undefined}>检查一下能不能用</Button>
              <Button type="primary" disabled={!models.length} onClick={() => setStep(2)}>下一步</Button>
              {!models.length && <span className="onboard-hint" style={{ alignSelf: 'center' }}>先点左边检查一下</span>}
            </div>

            {checkMsg && (
              <Alert
                style={{ marginTop: 12 }}
                type={checkMsg.ok ? 'success' : 'warning'}
                showIcon
                message={checkMsg.text}
                description={checkMsg.ok ? undefined : '密钥错了、地址少了 /v1、或者这个账号还没开通，都可能。改完再点一次「检查一下」。'}
              />
            )}

            {models.length > 0 && (
              <>
                <label className="onboard-label">用哪个模型</label>
                <Select style={{ width: '100%' }} value={model} onChange={setModel} options={models.map((m) => ({ value: m, label: m }))} />
                <p className="onboard-hint">不知道选哪个就用第一个，后面能改。</p>
              </>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="onboard-body">
            <h2>给助手起个名字</h2>
            <p className="onboard-sub">就是你以后叫它的名字。职责可以不填，它自己会问你。</p>

            <label className="onboard-label">名字</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={30} placeholder="比如：小马助理" />

            <label className="onboard-label">想让它帮你做什么（可不填）</label>
            <Input value={duty} onChange={(e) => setDuty(e.target.value)} maxLength={120} placeholder="比如：整理会议、查资料、写周报" />

            <label className="onboard-label">工作空间（必须选一个本地文件夹）</label>
            <div className="onboard-pick">
              <Input value={workspace} readOnly placeholder="它以后读写文件都在这个文件夹里" />
              <Button onClick={async () => { const p = await api.pickFolder(); if (p) setWorkspace(p); }}>选择文件夹</Button>
            </div>
            <p className="onboard-hint">选空文件夹或者你项目的目录。它只能在这个目录里动手，越界要你批。</p>

            <div className="onboard-actions">
              <Button onClick={() => setStep(1)}>上一步</Button>
              <Button type="primary" onClick={() => setStep(3)} disabled={!name.trim()}>下一步</Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="onboard-body">
            <h2>最后一步：让它说句话</h2>
            <p className="onboard-sub">点下面按钮，它会用你配的模型回你第一句。能回就说明整条链路通了。</p>

            <div className="onboard-summary">
              <div><Tag>服务商</Tag> {preset.name}</div>
              <div><Tag>模型</Tag> {model}</div>
              <div><Tag>助手</Tag> {name}</div>
            </div>

            <div className="onboard-tip">
              <b>建好之后可以这样用：</b>直接对它说「帮我搭个团队，一个查资料、一个写稿」，它会自己建助手，你只点同意。
              每个新助手都会自动带上「不猜、要依据、先读再改、交付前自验」的规矩。
            </div>

            <div className="onboard-actions">
              <Button onClick={() => setStep(2)}>上一步</Button>
              <Button type="primary" loading={creating} onClick={() => void start()}>开始使用</Button>
            </div>
          </div>
        )}

        <div className="onboard-foot">
          <button className="link-btn" onClick={onSkip}>{t('onboard.skip')}</button>
          <span className="onboard-hint">这只是一个起点，所有设置随时能在「设置」里改。</span>
        </div>
      </div>
    </section>
  );
}