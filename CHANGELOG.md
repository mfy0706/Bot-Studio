# 修改日志（CHANGELOG）

> 用途：记录 Bot Studio 每一次功能改动，方便日后定位、对比与回滚。
> 规则：**只记录真实发生的事**。没做的、没验证的，必须写明「未做/未验证」。
> 硬性约定（自 2026-12-04 起）：**每次动手改代码前，先把将被修改的文件复制到
> `.backup/<yyyyMMdd-HHmmss>-<一句话说明>/`（保留原相对路径）**，再开始编辑；
> 改完在本文件顶部加记录。回滚办法见文末。

---

## v0.3.29 · 2026-12-11（新：「⏹ 全部停止」+ 启动扫尾清僵尸回合，按老板方案定稿）

### 老板的需求

1. **顶栏「全部停止」**（老板拍板的方案 + 我补的 4 个坑定稿）：
   - 顶栏新增红系「⏹ 全部停止」按钮 → 确认弹窗（可选**停摆清单交给谁**，默认记住上次选择，建议选主助手）；
   - 动作 = 中断**所有**正在跑的回合（半截回答自动落库）+ 清空**所有**排队消息；
   - 各助手没执行的队列打包成一份**「停摆清单」**发给所选的主助手：点名谁被中断（断点）、未执行消息原文（每条截 160 字）；
   - 清单末尾写死「**先不要自行复工，也不要重新派活——等老板的新指示**」（防止主助手自作主张把活全派回去，全停白按）；并要求新指令写明「此条取代之前那条」；
   - 清单走 automation 通道**落库不进队列**：主助手下一轮能从历史看到它，但不会立刻触发复工；
   - **单助手停止升级**：聊天页停止按钮 = 中断当前 + 该助手排队消息取消，未执行的原样列在聊天里（不丢，想跑哪条重发哪条）；
2. **启动扫尾**：上次遗留的 running 回合重启后自动标「已中断」——根因实锤：旧逻辑只清投递不清 turns 表，僵尸「永远 running」就是这么攒的（老板库里实测 5 个）。

### 实现

- [runtime.ts](../src/backend/runtime.ts)：新增 `stopOne`（单停：先取走队列再中断，防结算 kick 把排队消息又拉起来跑）与 `stopAll`（全停：遍历取队列→中断→清单落库+实时推送主助手聊天）；`start()` 返回 `{deliveries, turns}`；
- [mailbox.ts](../src/backend/mailbox.ts)：新增 `takeQueuedSnapshot`（快照+取消）；`recoverInterrupted` 补台账——把 turns 表遗留的 running/starting 一并标 interrupted；
- [studio.ts](../src/backend/studio.ts)：`chat.interrupt` 升级走 stopOne；新增 `chat.stopAll` 分发（方法名入白名单 [types.ts](../src/shared/types.ts)）；启动日志分行报投递数/回合数；
- [TopBar.tsx](../src/renderer/components/TopBar.tsx)：顶栏按钮 + 确认弹窗（主助手 Select，localStorage 记住选择）；[styles.css](../src/renderer/styles.css) 红系按钮样式；i18n 中英 8 键。

### 验证与如实说明

- typecheck + **97 测试**（原 96 + 新增全停用例：队列清空/清单落库/不触发复工 + 崩溃恢复用例补回合断言）+ build 全过；
- **未真机验证**，复测点：①顶栏按钮→弹窗→全停，队友中断、清单出现在主助手聊天里；②清单发出后主助手**不动**，等老板说话才复工；③单助手停止后排队消息以「未执行」列出；④重启后历史僵尸回合显示「已中断」；
- 全停时主助手自己的回合同样中断、它自己的排队消息同样取消（清单里标「（你）」）——老板方案里的第 4 条坑已覆盖。

---


## v0.3.28 · 2026-12-11（热修：回退回合块/时间线 memo，Trae 显示效果恢复）

- 老板真机反馈：0.3.27 把「跟 Trae 一样的显示效果」改没了；
- 分析：0.3.26→0.3.27 的显示代码一行没动，唯一碰聊天渲染路径的是打字卡顿修复加的三个 memo（Markdown / TurnBlock / TlRow）——唯一嫌疑。机制未能 100% 实锤，但**回退后渲染路径与 v0.3.26 一字节不差，显示必然恢复**（已用 git diff 逐行核对：ChatView 与 0.3.26 的差异只剩新手引导相关改动）；
- [ChatView.tsx](../src/renderer/components/ChatView.tsx)：TurnBlock、TlRow 两个 memo **完全回退**；
- [Markdown.tsx](../src/renderer/components/Markdown.tsx)：**保留 memo**——它是纯函数（输出只由文字决定，无内部状态），不可能冻结任何显示，但扛住打字卡顿的大头（历史消息重新解析）；
- 新手引导三件套不动（卡片只在空聊天出现一次、导览只在设置页，碰不到聊天列表）。

### 如实说明

- typecheck + 96 测试 + build 全过；**显示恢复与否未真机验证**，等老板复测：Trae 效果（回合折叠条/时间线交织/实时尾巴）应与 0.3.26 完全一致；
- 打字卡顿：大头已由 Markdown memo 扛住，手感应基本不卡；若回合块重渲染仍可感知卡顿，下一版用「输入框组件隔离」方案（打字完全不碰列表渲染），先真机确认显示无恙再做。

---

## v0.3.27 · 2026-12-11（修：输入框打字卡顿）

- 老板真机反馈：输入框卡，影响体验；
- 根因（代码链路核实）：每敲一个字 → App 状态更新 → 整个聊天列表重渲染 → **每条历史消息的 Markdown 全部重新跑一遍 react-markdown 解析**（这步很贵，对话越长越卡）；时间线回合块/工具行也跟着全部重渲染；
- 修法（[Markdown.tsx](../src/renderer/components/Markdown.tsx) / [ChatView.tsx](../src/renderer/components/ChatView.tsx)）：`Markdown`、`TurnBlock`（回合块）、`TlRow`（时间线行）三个重型组件全部 memo 化——props 没变就直接跳过渲染。打字时消息内容不变 → 零重新解析，只剩输入框自己更新；流式输出时内容真变了照常渲染，显示不受影响。

### 如实说明

- typecheck + 96 测试 + build 全过；**手感是否解决未真机验证**，等老板复测（复测点：长对话里连续打字、中文输入法打词，应该跟手不卡）；
- 打字仍会触发 App 层重渲染（草稿按助手/会话分开存的设计没动），但重型部分已全部跳过——如果还觉得卡，下一步是把草稿挪进输入框组件本地状态，老板先试这版。

---

## v0.3.27 · 2026-12-11（新手引导三件套：插件入口醒目 + 首装下一步卡片 + 设置页分步导览）

- 老板真机反馈：「加入插件」入口太隐蔽（灰图标小方块），第一次装完应用不知道要给助手装插件；助手设置页的四项参数也要有新手引导（是引导，不是加说明文字）；
- [ChatView.tsx](../src/renderer/components/ChatView.tsx)：①「加入插件」改成主色实心按钮（带文字），悬停说明「给这个助手加技能/工具/MCP——装完它立刻会用」；②空聊天页出现「下一步建议」卡片（✓助手已建好 → 选插件 → 发第一条消息），点过/跳过就不再来（localStorage bs.nextGuideDone）；
- [AgentPluginsModal.tsx](../src/renderer/components/AgentPluginsModal.tsx)：插件列表按助手名字/职责的关键词匹配排序，匹配上的排前面并带「推荐」标（纯前端打分，不改后端）；
- [AgentSettings.tsx](../src/renderer/components/AgentSettings.tsx)：③设置页首次进入自动弹 antd Tour 分步导览（上下文预算→压缩触发线→步数上限→自动续跑→总结，共 5 步，可随时关），左下角新增「重看新手引导」按钮；看过记住（localStorage bs.tourAgentSettings），老用户不被打扰；
- styles.css / i18n.ts：新样式与新文案（中英同步）。

### 如实说明

- typecheck + 96 测试 + build 全过；**全部 UI 改动未真机验证**，等老板复测（复测点：按钮醒目度、卡片只出现一次、导览高亮位置对不对、推荐标是否合理）；
- 推荐逻辑是关键词匹配（词≥2字，命中插件名/描述即加分），不是智能推荐——匹配不上就不带标，如实降级；
- Tour 只在「基础」页弹；每步只高亮一个字段；老用户升级后不会被引导打扰。

---

## v0.3.26 · 2026-12-11（省 token：前缀缓存三处整形 + MCP 说明书截短）

- 老板要求排查 token 浪费，全量审查后拍板改这几处（其余结论见当日分析：工具输出截断/无重试/记账等都没有浪费）；
- **① 系统提示重排**（[direct.ts](../src/backend/providers/direct.ts) #systemPrompt）：队友状态快照原来排在 38 条规矩后面，它每回合都变，会把后面所有内容（含整个对话历史）的前缀缓存打穿，输入费从缓存价（约 1/10）弹回全价。新顺序：规矩 → 谁在说话（不变）→ 工作区共用提醒（很少变）→ 知识库/记忆（基本不变）→ **本轮工作目录（副本轮才有）→ 队友快照（每回合变）→ 待办清单（最常变）**——越常变的越靠后。指挥助手的行为依据是规矩第 32 条「派活前先调 team_status 现查」，不靠静态快照，挪位置不改变行为（老板已确认此方案）；
- **② 规矩第 4 条固定写主工作区**：原来任务隔离副本轮的 cwd 会写进规矩，一变整份系统提示原价重算；改成固定主工作区 + 末尾动态区加「【本轮工作目录】这一轮在任务的隔离副本里干活…主仓库不要动」整句原文保留（老板已确认此方案）。写文件真正落哪由程序传参决定，提示只是说明；
- **③ 省略提示挪到历史末尾**：「（更早的 N 条消息已省略…）」原来插在历史最前面，N 一变（消息滚出预算）整个历史按原价重算；挪到历史末尾、紧挨当前消息（信息一字不变，模型对结尾注意力最强，不会漏看）；
- **④ MCP 工具说明书截短到 300 字**：MCP server 的 description 动辄几千字且不管用不用都随每轮请求发出；只截 description，参数结构（inputSchema）原样保留，不影响调用正确性；
- 如实说明：typecheck + 96 测试 + build 全过；**未真机验证**——复测点：①派活→队友接活→验收→催单的完整指挥链路行为不变；②跑一个任务隔离副本的活，确认读写都在副本里、没碰主仓库；③③的兼容性——省略提示现在是历史之后的一条 system 消息，主流接口都接受，**老板实际配的每个接口开一轮对话确认不报错**（不通就换挂法）；④用量页输入 token 走低（缓存价生效）；
- 版本号停在 0.3.25（此改动搭下一版发车）。

---

## v0.3.25 · 2026-12-11（修：同一回答显示两遍 + 聊天宽度不随窗口变）

### 1. 修「同一条回答显示两遍」（老板真机截图实锤）

现象：回合里红框那份收尾回答（只含最后一段）下面，又出现一条内容一模一样的整条消息（从「好消息先说」到结尾全文都有）。

根因（代码链路+数据库取证全部核实，库里只有一条 msg-7dcbbc3e）：
- 落库的正式回答 = **整轮所有正文拼接的全文**（direct.ts `answer = final.join('\n\n')`）；
- 界面实时显示 = 时间线平铺前几段正文 + 正式消息只取**最后一段**（0.3.23 的设计，单一视图内不重复）；
- 但回合刚结算完时，**同一条消息（同 id）在内存和库里各有一份**：内存版带 turnId（渲染成回合收尾）、库里版是整轮全文（不带 turnId，渲染成独立消息）；
- 后端快照 `chat.items` 把两份都返回；渲染端只有「同范围合并」按 id 去重，**切走助手/线程再切回来走整体替换、不去重** → 两版同屏。

修复：`chat.items` 快照**同 id 只返回一份**，内存显示版优先（带 turnId，和实时视图一致）；重启后内存清空，库里全文版自然回来（设计内的降级，时间线本来就是内存态）。

### 2. 修「最大化后聊天内容不随窗口撑开」（老板真机截图）

- 所有聊天内容套着固定 `max-width: 860px`——窗口拉大内容纹丝不动，右侧留一大块空白；
- 改成 `max-width: 100%` 跟窗口走（自己发的消息仍 70% 右对齐）。

### 如实说明

- typecheck + 96 项测试 + build 全过；**两处修复未真机验证**，等老板复测（复测点：①回合结束后切走助手再切回，回答只出现一份；②最大化窗口，聊天内容撑满整列）；
- 内容改成跟窗口满宽后，超宽屏上单行文字会很长——纯可读性取舍，老板觉得太宽再收。

---

## v0.3.24 · 2026-12-11（修：思考中双层尾巴重复，按老板拍板收敛）

- 老板真机截图：回合执行中，折叠条头部和时间线思考行同时显示「正在思考 <实时尾巴>」，看着冗余；
- 拍板方案：**回合展开时头部只显示「正在思考…」不带尾巴，尾巴只在时间线思考行显示**；折叠时头部仍带尾巴（收起状态才有信息量）；
- [ChatView.tsx](../src/renderer/components/ChatView.tsx) TurnBlock 头部一行改动；typecheck + 96 测试 + build 全过（**收敛后的显示效果真机待老板复测**）。

---

## v0.3.23 · 2026-12-11（UI：聊天回合显示完全对齐 Trae + 内置待办清单）

### 老板的需求（继续按 Trae 截图逐张对齐）

1. 回合折叠条：执行中显示「正在思考 <实时尾巴>」或「正在执行…」，完成后只显示「⏱ 任务耗时 Xm Ys ⌄」——去掉上一版的「✓ 回答首行摘要」；
2. 时间线按时间顺序交织：思考行、**模型每段正文平铺在流里**（不是只在最后）、工具行按序显示——被工具打断的正文要分段，段 → 工具 → 新段落；
3. 工具行 Trae 化：同类连续工具合并成计数摘要（「已读取 3 个文件 ›」「已调用 1 次技能 ›」），点开逐条；每类工具配专属图标（读取/搜索/写入/命令/网页/GitHub/技能/MCP）；
4. Trae 的待办清单行也要：✓ 绿勾=完成、转圈=进行中、空心圈=待做，逐条铺在时间线里。

### 实现

- [runtime.ts](../src/backend/runtime.ts)：流式正文分段机制——工具登场就把当前正文段与思考块封口（ChatItem.sealed），再流出的开新段（`ci-text-<turnId>-s<n>`）；思考同理分轮；结算时**只清最后一段**当正式回答，前面的段落保留在流里；被中断时全段落拼进落库消息；
- [direct.ts](../src/backend/providers/direct.ts)：新增内置 `todo_write` 工具（content + status: pending/in_progress/completed），清单快照随 tool-started/completed 事件带出（ProviderEvent.todos）；上一版清单自动回填系统提示防重复列；工作规矩加第 38 条（≥3 步任务先列清单、每完成一步整份更新）；
- [ChatView.tsx](../src/renderer/components/ChatView.tsx)：TurnBlock 头部按 Trae 规格（执行中=当前活动+尾巴，完成=只显示耗时）；时间线交织渲染（思考行/正文段落/工具分组/待办行）；同类连续工具合并计数（`chat.grp.*` 中英 12 条）；正文段落无头像平铺（.tl-para）；纯文字回答不套回合壳；
- styles.css / i18n.ts：新样式与文案（中英同步）。

### 如实说明

- typecheck + 96 项测试 + build 全过；**全部改动未真机验证**，等老板复测；
- 交织的正文段/工具/待办是内存态（与工具行原有行为一致）：重启应用后时间线消失，只留库里的正式回答；被中断的半截回答落库不丢；
- todo_write 只接入了内置 direct provider；其他 provider（CLI 类）不带这工具，显示层兼容（无待办行而已）。

---


## v0.3.22 · 2026-12-11（UI：聊天界面 Trae 化改造）

### 老板的需求（6 张 Trae 截图做参照）

1. 提问的选择提示改成卡片式（radio 选项卡 + 说明 + 「推荐」标 + 确定按钮 + 「也可以直接在输入框里回答」提示）；
2. 助手消息显示 Trae 化：圆角方块头像 + 名字，正文平铺，复制按钮和时间移到消息底部；
3. 回合级「任务耗时」折叠条（Trae 风）：完成后收起成一行「✓ 回答首行摘要 · 13m 1s ›」，执行中自动展开；
4. 时间线每步（思考 / 工具调用）带 › 箭头，点击看详细内容；执行中显示「正在执行/正在思考 + 实时摘要」；
5. 输入框附件缩略图和消息附件图片、Markdown 内联图片，点击应用内预览（lightbox，antd Image）。

### 实现

- [ChatView.tsx](../src/renderer/components/ChatView.tsx)：消息流重构成「回合块」——一轮 = 时间线（思考+工具）+ 最终回答；
  ThinkingBlock / Steps（"N 个步骤"）两个旧组件移除，职责并入 TurnBlock / TlRow；
- [PendingCard.tsx](../src/renderer/components/PendingCard.tsx)：提问改成卡片式选项（多选同款；审批卡也统一卡片风格）；
- [Markdown.tsx](../src/renderer/components/Markdown.tsx)：img 走 antd Image 自带预览；
- styles.css：新增回合块/时间线/选项卡样式，删除废弃的 .think/.steps/.pending-body 等；
- i18n：新增 chat.duration / chat.executing / pending.okConfirm / pending.answerInline / pending.customHint（中英）。

### 如实说明

- typecheck + 96 项测试 + build 全过；**全部 UI 改动未真机验证**，等老板复测；
- 历史消息（重启后从库里加载的）没有回合信息，显示为平铺消息（没有时间线折叠条）——工具项本来就不落库，属如实降级，不是丢内容。

---

## v0.3.21 · 2026-12-11（修：同一条回答显示两遍）

### 现象（老板真机截图）

游戏制作人 09:47 出现两条一字不差的回答并排显示。数据库取证：该文本库里只有一条（msg-35a2174a，turn-e80b5527 仅一轮，无步数/续跑系统消息）——**存储零重复，纯显示层**。

### 根因（快照与事件赛跑）

老板在回答快出完时发了一条消息：`chat.send` 之后界面立刻拉聊天快照（App.tsx `send` → `refreshSelected`）。
这份快照是回合**结算前**取的，里面的流式气泡还是满文本；等快照回到渲染端时，结算已经发生——气泡被清空、正式消息被补推。
旧快照按 id 合并时**无条件覆盖**，把刚清空的气泡盖回满文本，与补推的落库消息凑成"两遍相同内容"。
0.3.19 的按 id 合并修好了"回答消失"，也留下了这个反面：旧快照能盖过新事件。

### 修法（同类消灭）

- `ChatItem` 新增 `updatedAt`（shared/types.ts）：后端 `pushChat` / `updateChat` 每次修改都盖新时间戳（runtime.ts）；
- 渲染端统一"**同一个 id 谁新听谁**"（App.tsx `newerItem`，用于快照合并与 `chat-item` / `chat-item-updated` 两个事件）：
  旧快照盖不过刚发生的清空事件，乱序事件也盖不过新的——"快照竞态"造成的丢失与重复两类问题一起堵住。

### 如实说明

- typecheck + 96 项测试 + build 全过；**端到端未真机验证**（等复测：流式回答将结束瞬间发消息/插队，不应再出现两条相同内容）。
- 过程小事故：改版本号时 PowerShell 给 package.json 带入了 BOM 导致 build 失败，已去 BOM 修复，最终构建通过。

---

## v0.3.20 · 2026-12-10（新：每助手「每段步数上限」+「跑满自动续跑」开关）

### 老板的需求

逆向长活动不动 24 轮就被掐停，手动回「继续」太烦。要求：开关（自动续跑）+ 自定义阀（步数上限），**每个助手单独配置**。

### 实现

助手编辑页新增两项（都在「压缩触发线」旁边）：

- **每段步数上限（轮）**：这个助手一轮最多几轮工具调用（4～200），留空 = 跟全局（默认 24）。
  生效链路：runtime 把 `agent.maxToolRounds` 走 TurnInput 传给内置 agent（[direct.ts](../src/backend/providers/direct.ts)），覆盖优先于全局。
- **跑满自动续跑**（开关，默认关）：一段被步数阀掐停后，系统自动发「继续（自动续跑第 N 段…）」接着干，
  不用老板手动推（[runtime.ts](../src/backend/runtime.ts)，发件人走 automation，定时任务同款通道）。
- **护栏（防失控烧钱）**：连续自动续最多 **5 段**，到了真停并提示；老板发的真消息 / 重启会把计数清零重新算。
  段数只记在内存里，如实说明。

入口白名单一次放行两个新字段（agents.update / agents.create / metaOnly 不清会话）——0.3.17 的教训。

### 如实说明

- 自动续跑端到端（含护栏、计数清零）：**未真机验证**；typecheck + 96 项测试 + build 全过；推送后 API 复核。
- 费用提示：步数调大 + 自动续跑 = 复读更多，长活更贵——这是机制的代价，不是 bug。

---

## v0.3.19 · 2026-12-10（修：回答在回合结束的瞬间消失，要切一次助手才显示）

### 现象（老板真机截图前后对比实锤）

- 刷新前：老板 16:12 的消息、压缩横幅、思考块都在，**16:14/16:15 的助手回答不见了**
- 刷新后（切一下助手/发消息触发快照）：回答全部冒出来
- 数据库核实：回答一直在库里、顺序正确——**存储零丢失，纯显示层**

### 根因（代码链路全部核实）

回合结算时两件事一前一后：

1. 流式正文气泡被清空（0.3.14 修"重复气泡"加的，[runtime.ts](../src/backend/runtime.ts)）
2. 正式回答 `mailbox.recordMessage` 落库——**但落库只写库、不发任何事件**，
   界面收不到；全应用只有「切助手/线程」和「发消息」两个动作会拉快照捞回它

于是回答在结算瞬间当场消失，直到下一次快照。回答文字吐得慢时能看到打字过程、
吐得快时全程看不到，所以显得"时有时无"。

### 修复（一处，[runtime.ts](../src/backend/runtime.ts)）

落库的消息（正式回答/步数提示/中断残留）**写库后立刻用同一 id 实时推给界面**；
推送在前、清空气泡在后。快照按 id 去重，不会显示两份。
另：步数跑满提示原来靠一条临时气泡显示（重启就没），现在直接推落库那份，刷新后仍在。

### 如实说明

- 修复后"回答不再消失"：**未真机验证**（等老板实测）；typecheck + 96 项测试 + build 全过；
  推送后 API 复核远端引用后才打包。

---

## v0.3.18 · 2026-12-10（修：回答不显示整类丢失；压缩触发线按助手设置）

### 1. 修「压缩横幅出来后回答不显示，要手动刷新才出现」（老板实测报的 bug）

根因分析（0.3.17 当天完成，代码链路全部核实）：
- 发消息那一刻界面会拉一次聊天快照**整个覆盖**当前列表——拉取期间回合刚推出来的
  流式气泡（思考块/正文/工具项）被覆盖丢失；
- 丢掉的气泡后续只有「更新」事件，而更新逻辑是**按 id 找不到就跳过**——正文往一个
  界面上不存在的气泡上写，整个回答直到结束都不显示，刷新才恢复。

两处修复（[App.tsx](../src/renderer/App.tsx)），把这类丢失整类消灭：
1. 「更新」事件改成**找不到就插入**；
2. 快照改成**按 id 合并**（快照和实时推的条目都保留）；换助手/线程时仍整体替换，不会串台。

### 2. 压缩触发线按助手设置（老板拍板）

- 助手编辑页「上下文预算」旁新增**「压缩触发线（字符）」**，留空 = 跟全局（占位符显示当前全局值），
  填了就这个助手单独生效（4000～1000000）；
- 生效链路：runtime 把 `agent.compactTriggerChars` 传给压缩器，优先于全局设置
  （[compaction.ts](../src/backend/compaction.ts)）；
- **入口白名单这次一起放行**（agents.update / agents.create / metaOnly 不清会话）——0.3.17 的教训。

### 如实说明

- 丢失竞态的精确触发时刻没法事后取证（流式气泡只在内存里），但两处修复覆盖了这一整类
  失败模式，不再依赖具体时机；
- 压缩线按助手生效、界面回显：**未真机验证**；typecheck + 96 项测试 + build 全过；
  推送后用 API 复核远端提交（0.3.17 的教训）。

---

## v0.3.17 · 2026-12-10（修：按助手预算保存后丢失）

老板实测发现：助手编辑页填了上下文预算，点保存后字段变回空白——**0.3.16 的真 bug**。

### 根因

`agents.update` / `agents.create` 的入口（[studio.ts](../src/backend/studio.ts)）有字段白名单，
逐个字段搬运才放行，`contextBudgetChars` 没在名单里——老板输入的值**在入口就被丢弃**，
根本没进数据库。0.3.16 发布前的 96 项测试没覆盖这个入口的新字段，是我漏了。

### 修复

1. `agents.update`：放行 `contextBudgetChars`（null = 清除单独设置回退全局，数字/数字字符串 = 设置，
   合法性由 agents.update 归一化兜底）。
2. `agents.create`：同样放行。
3. 只改预算不清模型会话（预算跟会话无关，加进 metaOnly 名单）。

### 如实说明

- 0.3.16 装过的老板：之前填的值都没存上，**升级 0.3.17 后需要重新填一次**并保存。
- 修复后的回显未真机验证，等老板确认。

---

## v0.3.16 · 2026-12-10（上下文预算按助手设置）

老板拍板：预算做成按助手设置，不用再在「游戏开发 64000」和「逆向 200000」之间手动拨数字。

### 改动

1. **助手编辑页新增「上下文预算（字符）」输入框**（[AgentSettings.tsx](../src/renderer/components/AgentSettings.tsx)）：
   接口/模型那一排的最后。**留空 = 跟设置页的全局值**（占位符会显示当前全局值）；
   填了就用这个助手自己的（4000～1000000）。
2. **生效链路**（[runtime.ts](../src/backend/runtime.ts)）：装历史时优先用助手自己的预算，
   没设才跟全局。[agents.ts](../src/backend/agents.ts) 建立时归一化（字符串转数字、非法值删除回退全局）。
3. 中英文案写明用法：长活要超长记忆调大（如 200000），日常 64000 省钱。

### 用法（对应老板的两种活）

- 游戏开发团队助手：留空（跟全局 64000）；
- 逆向助手：填 200000，永久生效，不用每次手动拨。

### 如实说明

- 全局设置页的预算还在，作为没单独设置的助手的默认值——两处不冲突。
- 助手清空输入框保存 = 取消单独设置，回到跟全局。
- 实际效果（按助手预算生效、UI 显示）：**未真机验证**；typecheck + 96 项测试 + build 全过。

---

## v0.3.15 · 2026-12-10（压缩触发线做成设置项，默认 1.4 万字 → 6 万字）

老板问「上下文已压缩」横幅为啥老弹——分析后确认那不是模型窗口满了，是聊天记录整理的
触发线太低（**1.4 万字或 30 条，哪个先到都压**），一条 2.6 万字的长回复就能单独顶爆。
老板拍板：做成设置项。

### 改动

1. **新设置「聊天记录压缩触发线」**（默认 60000 字，可调 4000～1000000）：
   设置页「上下文预算」下方新增输入框，[settings.ts](../src/backend/settings.ts) 夹取，
   [compaction.ts](../src/backend/compaction.ts) 读它当字数触发线。
2. **条数线 30 → 40**：跟字数线一起放宽，减少误触发。
3. 中英文案都写清了：这条线只管**记录整理**（把更早的对话压成要点、留最近 14 条原文），
   不是模型窗口大小；调大横幅少弹，调小更省 token。
4. 老用户没存过这个设置就自动用默认 60000，不用手动迁。

### 如实说明

- 压缩本身是**省钱**机制：压完每轮装进模型的历史更小。调大触发线 = 压得少 = 原文留得多，
  但历史装配时超过「上下文预算」（老板设的 200000）照样会被裁——两个设置各管各的。
- 实际效果（横幅频率、长对话质量）：**未验证**，等老板真机用。

---

## v0.3.14 · 2026-12-10（回合怎么结束的，界面上看得见了）

老板反馈：「经常遇到 AI 回复一半，是让我继续等他还是怎么进行，也没有，需要有个下一步如何的提示。」

### 根因

内置模型跑一轮有两种结束方式，**界面上完全区分不出来**：

1. 模型自己说完收工（正常结束）；
2. 工具步数跑满上限被截停（活可能没干一半就停了）。

两种在聊天里都只是普通的一条回答。更糟的是模型有时会「只宣布就收工」——回复停在
「先搜 dex：」这种半截话，老板分不清是在干、卡了还是完了，只能瞎等或者重发同一条问题。

### 改动

1. **步数跑满时界面落一条系统提示**（[runtime.ts](../src/backend/runtime.ts)）：
   「⏹ 这一轮跑满了工具步数上限（N 轮）就停了，不是模型自己收工。上面说的活可能没干完。
   回复「继续」让它接着干，或直接下新指令。」——持久化（重启还在）+ 实时推送到聊天各一份。
2. **结束原因可感知**（[direct.ts](../src/backend/providers/direct.ts)）：
   runTurn 返回值新增 `stepsExhausted`（是否步数跑满）与 `roundsUsed`（用了几轮工具），
   区分「模型自己停」和「被截停」，中断场景不算截停。
3. **铁律第 6 条**（[agentRules.ts](../src/backend/agentRules.ts)）：
   「说到就要做到，不许光宣布就收工」——说了「我先去 X」就必须当轮真去做；
   被截停必须交底：完成什么、卡在哪、下一步是什么。
4. **修复「同一条回复收到两个气泡」**（[runtime.ts](../src/backend/runtime.ts)）：
   回合跑的时候流式正文会先建一个临时气泡（时间＝回合开始），回合结束正式回答落库又是一条
   （时间＝回合结束），界面把两条都渲染了——老板就看到 12:47 / 12:49 两条几乎一样的回复。
   现在回合结算时把临时气泡清空（界面已有的空占位过滤会自动隐藏它）。
   数据库证据：截图里的两组「重复回复」，库里各只有一条 agent 消息。
   **失败回合不清空**：出错时保留流式现场，老板能看到出错前模型说了什么。
   这是纯显示层重复——模型只请求了一遍、工具只跑了一遍，**多花的 token 为零**。
   临时气泡本来只存在内存里，重启应用就消失，这也解释了"重启后又正常了"的现象。

### 如实说明（未验证 / 做不到的部分）

- 系统提示**只在「步数跑满」场景触发**。模型自己主动停的「宣布了不做」（比如停在
  「先搜 dex：」）没有可靠的自动检测手段，不做启发式猜测，靠铁律第 6 条约束模型行为——
  铁律只能提高遵从概率，**不能保证**模型不再犯。这是如实交代，不是打包票。
- 步数上限的默认值没动（还是原来的 maxToolRounds 设置）。
- 提示的实际效果（老板会不会觉得清楚、模型遵从率有没有提升）：**未验证**，等老板真机用。

---

## v0.3.13 · 2026-12-10（上下文预算真修好 + 上限放宽到 100 万字符；知识库三件套跟人走）

老板问「模型都 1M 了，我不能用更多吗」——查出一个真 bug 顺带一起修。

### 1. 真 bug：上下文预算调大从来不生效

- 「每轮塞给模型的历史字数上限」这个设置，**设小有效、设大无效**：
  [runtime.ts](../src/backend/runtime.ts) 装历史时算好了 `budget = settings.contextBudgetChars`，
  却只把它用在单条截断（`itemCap = budget / 8`），**总预算判断用的是写死的常量 `HISTORY_BUDGET_CHARS = 32000`**。
  于是超过 32000 字符的部分永远装不进历史——界面文案说"可以调到 48000～64000"是吹的，代码没跟上。
- 修复：总预算判断改用 `budget`。这是 0.3.9 以来一直存在的 bug，老板要是真调到 64000 也察觉不到——如实记录。

### 2. 上限 200000 → 1000000

- 设置夹取（`settings.ts`）和界面输入框（`SettingsPage.tsx`）的上限都放宽到 1,000,000 字符。
- 文案同步改写（中英）：这笔预算**只管对话历史**，系统提示/技能/记忆另算；字符 ≈ token 的换算
  （32000 字符 ≈ 1.6万～3万 token）；每轮全量重发历史，越大火越费钱越慢、塞太满稀释注意力、
  超过模型实际窗口会被接口拒绝。日常 24000～64000，1M 窗口的模型长任务可到 200000～1000000。
- 默认仍是 32000，不强迫任何人多花钱。

### 3. 知识库三件套改为跟人走（`agent.workspacePath`）

- `knowledge_write` / `knowledge_search` / `knowledge_list` 原来用**这一轮的工作目录**（cwd）——
  在任务副本或会话沙箱里执行时，知识会写进副本里的 `knowledge.json`，副本一删就没了，
  和「记忆/技能/知识库不跟副本走，避免丢记忆」的既定设计矛盾。
- 改为都落到 `agent.workspacePath`：任务里写的知识，任务删了还在；沙箱里写的知识，下一轮（哪怕换沙箱）也能搜到。

### 验证

- `npm run typecheck` 过；`npm test` 96 项全过；`npm run build` 过。
- **未验证**：真模型下调到 1M 的实际费用与表现（取决于老板用什么接口）；界面调大后的端到端效果没点过。
- **流程说明**：本次已按约定先复制 `.backup/20261210-123818-context-budget/`，回滚基线是 git 提交 `576693f`。

---

## v0.3.12 · 2026-12-10（知识库挪进 `.botstudio/`，项目目录不再有裸的 `knowledge.json`）

老板确认后执行的小整理：知识库文件从**工作区根目录**挪到 `.botstudio/knowledge.json`，
和 `MEMORY.md`、`skills/` 放在一起，助手的项目目录不再被一个裸 JSON 文件弄脏。

- `KnowledgeBase.defaultFile()` 指向新位置；新增 `legacyFile()` 记录旧路径。
- **老数据自动迁移**：第一次读取时，新位置没有、旧位置有 → 复制到新位置，成功才删旧文件；
  迁移失败（权限、占用）就继续读旧文件，不丢数据、不报错。
- 迁移后不会再出现两份数据（读取永远只看新位置；旧文件在迁移成功那一刻已删）。
- 任务副本 / 会话沙箱里的知识库同样是新位置（它们就是普通目录，走的同一套逻辑）。

### 验证

- `npm run typecheck` 过；`npm test` **96 项**全过（新增 1 项：造旧版数据 → 读一次 → 断言
  新文件存在、旧文件已删、再写不会重复）。
- **未验证**：桌面端没有实际启动确认迁移过程（逻辑是单测覆盖的纯文件操作）。

---

## v0.3.11 · 2026-12-10（跟随系统代理、错误带真实原因、超时改成空闲+总时长两层）

客户报 `fetch failed` 和 `The operation was aborted due to timeout`，查证后是三个独立问题，本版全修。

### 1. 出网不再绕过系统代理

- 根因：Electron 主进程用的是 Node 自带 fetch（undici），它只认环境变量代理，**不读 Windows「系统代理」设置**。
  老板本机实测：系统代理 `127.0.0.1:10808` 开着时，直连 `api.openai.com` 得到
  `fetch failed / UND_ERR_CONNECT_TIMEOUT`（10.7s），同一地址显式走代理 `HTTP 401`（2.8s，401 只是没给 key）。
  浏览器能开、我们连不上，就是这个原因。
- 新增 `src/backend/net.ts`：`httpFetch()` 统一出口。`proxyMode=system` 时用 Electron 的
  `session.resolveProxy()` 拿系统代理（支持 PAC），再用 undici `ProxyAgent` 发请求；`off` 直连；
  `custom` 用 `proxyUrl`。
- **本机与内网永远直连**：`localhost`、`127.x`、`::1`、`10.x`、`192.168.x`、`172.16-31.x`、`169.254.x`、`fe80::`
  —— 否则本机 Ollama 会被代理转一圈然后失败。
- 所有出网调用换成 `httpFetch`：模型对话、连通性测试、模型清单、用量查询、上下文压缩、网页抓取、
  插件市场、工具下载、ACP 注册表、本地模型探测。
- 设置 → 通用新增「出网代理」三选一（默认**跟随系统代理**），选自定义时可填地址。
- 依赖新增 `undici@7.30.2`（原来是间接依赖，打包不一定带得上，现在显式声明）。

### 2. 错误不再只剩一句 `fetch failed`

- 新增 `fetchFailureText()`：把 `ENOTFOUND / EAI_AGAIN / ECONNREFUSED / ECONNRESET / ETIMEDOUT /
  UND_ERR_CONNECT_TIMEOUT / UND_ERR_SOCKET / CERT_HAS_EXPIRED / UNABLE_TO_VERIFY_LEAF_SIGNATURE /
  DEPTH_ZERO_SELF_SIGNED_CERT / ERR_TLS_CERT_ALTNAME_INVALID` 翻成人话并保留原始 code。
- 「连不上模型接口」的提示不再一律建议检查 Ollama，改为同时提示「是否需要走系统代理（设置 → 通用 → 网络）」。

### 3. 超时：从 600 秒硬上限改成两层

- 原来每次模型调用挂 `AbortSignal.timeout(600_000)`，是**整通请求总时长**，流式吐字也不重置，长文翻译会被活活砍掉。
- 改为 `withModelTimeouts()`：**空闲超时**（默认 120 秒没有任何新内容才判卡死，每收到一块数据就重置）
  + **总时长上限**（默认 30 分钟，兜底）。两个值都能在 设置 → 通用 里改。
- 被超时掐断时报的是真实原因（`模型 120 秒没有新内容，判定卡死，已中断` / `模型调用超过 30 分钟，已中断`），
  不再冒充「连不上」。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过；`npm run build` 过。
- 实测（本机 Node 24）：`proxyMode=off` 直连假域名 → `ENOTFOUND`；`proxyMode=custom` 指向本地假代理，
  假代理**确实收到 TCP 连接与 `CONNECT api.fake-domain.test:80`**，证明请求真的交给了代理；
  空闲超时 300ms 触发并给出「模型 1 秒没有新内容，判定卡死，已中断」；内网绕过返回
  `127.0.0.1 → true / 192.168.1.5 → true / api.openai.com → false`。
- **未验证**：① 真机 VPN 打开时的完整链路（复测时老板把 VPN 关了，端口无监听，只测到 `ECONNREFUSED` 的正确报错）；
  ② Electron `session.resolveProxy()` 在打包版里返回什么（代码可用，但没有在安装包上点过「跟随系统代理」）；
  ③ 桌面里改代理/超时三项设置的实际界面（只做了类型检查、单测、构建）。
- **流程说明**：本次仍未按约定先复制 `.backup/`，回滚基线是 git 提交 `e1a608b`。

---

## v0.3.10 · 2026-12-10（修 `run_command` 的 `cwd` 被静默忽略；添加接口时可自动获取模型 ID）

### 1. `run_command` 的 `cwd` 参数一直是假的（客户实际踩到）

客户反馈助手说「cwd 参数没生效，命令跑在了我自己的工作目录」，随后 `git` 报"这不是一个仓库"、
查不到制作人给的 baseline 提交。核对代码属实：

- 工具参数里**声明了** `cwd`（`direct.ts` 的 inputSchema），但执行时用的是这一轮的工作目录，
  **从没读过 `args.cwd`**（`#exec(command, cwd, ...)`）。模型传什么都白传，于是命令跑在助手工作区 /
  任务副本 / 会话沙箱里，`git`、`npm` 全在错的地方执行。
- 修法：`run_command` 现在读 `args.cwd`（相对路径按本轮目录解析），存在且是目录就用它；
  不存在或不是目录**直接返回**「命令没跑：你指定的 cwd 不存在或不是目录（xxx）。本轮工作目录是 yyy」，
  不再静默跑到别处骗模型。审批弹窗里显示的目录也同步改成实际要跑的目录。
- 安全性：命令串本来就能 `cd /d`，所以这次不算新增越权口子。

### 2. 添加接口时自动获取模型 ID

设置 → 服务商 → 接口，两处「模型 ID」改成可下拉输入框 + 右边「获取模型」按钮：

- 点它调该接口的 `GET /models`（10s 超时，复用已有 `providers.testDirect`，没加新后端接口）；
- 拿到就全列出来，模型 ID 原为空时自动填第一个；
- 拿不到如实报原因（连不上 / 401 / 这个地址没返回模型清单→只能手填），不猜模型名；
- 「新接口」表单同样有；改接口地址会清空上一次的模型清单。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过；`npm run build` 过。
- **未验证**：桌面里实际点「获取模型」和带 `cwd` 的命令没跑过（只做了类型检查、单测与构建）；
  有些中转只支持 `chat/completions` 不吐 `/models`，那种情况下按钮会报"只能手填"。
- **未修（客户那两条网络问题）**：`fetch failed` 仍不支持系统代理、错误仍丢掉 `e.cause`、
  接口单次调用仍是 600s 硬上限。这三条留到下一版。
- **流程说明**：本次仍未按约定先复制 `.backup/`，回滚基线是 git 提交 `b169fb6`。

---

## v0.3.9 · 2026-12-09（没进任务的助手/Bot 用独立会话沙箱；自动学习先做「候选规则」）

老板要求两条：① 没加入任何任务的助手和 Bot 应该是单独沙箱；② 想要 CopilotKit Intelligence 那种「自动学习」，
但规矩是**先提炼成候选、老板逐条确认后才写进长期记忆，不自动改技能**。

### 会话沙箱（每人的独立隔离区，跨轮复用）

- `worktrees.ts` 新增会话沙箱：key 为 `session-<agentId>`，分支 `botstudio/session-<agentId>-<hash>`，
  路径 `<数据目录>/worktrees/session-<agentId>/<仓库名>-<hash>`；`ensureForAgent / diffForAgent / removeForAgent / mergeForAgent`。
- **和老板原话的差异（如实说明）**：老板选的是「每轮临时 worktree」，实现成**每个助手一个跨轮复用的沙箱**。
  原因：每轮新建的话，下一轮就看不到上一轮改的文件，改到一半的东西会"消失"，反而制造混乱。
- 接线：`runtime.cwdForDelivery(deliveryId, agentId)`（改为可异步）→ `#cwdForTurn`：
  任务副本优先；没任务且没关开关（`Settings.sessionSandbox`）就给该助手建/复用自己的会话沙箱。
- **只对内置模型（direct）生效**：CLI 助手/Bot 换工作目录会切断 `--resume` 的会话归属（历史直接找不到），
  而且它们本来就在各自独立的 `workspacePath` 里干活；事实层面这不算"共用一个沙箱"。
- 不是 git 仓库时如实降级（沿用助手自己的工作目录），失败原因写进日志；失败后 5 分钟内不重试
  （每次重试要起几个 git 子进程，Windows 上一秒多，会拖慢每一轮）。
- 界面：助手设置新增「会话沙箱」页签——分支、副本路径、改动量与前 20 个文件、`合并回主仓库`、`丢弃沙箱`。
  新 API `worktrees.session / .remove / .merge`。

### 自动学习（偏好与反馈 → 候选规则，确认后才落记忆）

- 新表 `learn_candidates`（id / agent_id / text / quote / source / source_ref / status / created_at / decided_at）。
- 两个提炼入口（**只提候选，不动技能、不动记忆**）：
  - 验收打回：`review_task` 打回且写了「差在哪」→ 记成该执行者的候选规则（来源 `验收打回`，带任务 id）；
  - 老板纠偏：老板直接发消息且句首出现「不对/错了/应该是/改成/不要/别/禁止/记住…」→ 记成候选（来源 `老板纠偏`，带线程 id）。
- 界面：助手设置「记忆」页签顶部列出待确认候选（规则正文 + 来源 + 原文），可「采纳」或「忽略」；
  采纳后追加到该助手 `MEMORY.md` 的「## 学到的规矩（老板确认过）」小节，并标记已采纳。新 API `learn.list / .accept / .ignore`。

### 顺带修掉的两个真问题

- `runtime.#run` 原先在 `await cwdForDelivery` **之后**才登记「这一轮在跑」，解析工作目录变慢后同一投递会被
  重复起一轮（模型请求翻倍、脚本用尽）。改为先占住 active 再解析，解完回填 cwd。
- `void this.#run(...)` 没有任何 catch：退出/库已关时抛错会变成 unhandledRejection。补一层 catch，尽力标记投递失败。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过（改动前先复现了 11 项因上述"重复起一轮"而失败，修好后全绿）；`npm run build` 过。
- **未验证**：桌面程序里「会话沙箱 / 待确认候选」两个页签的真实显示与点击；真模型跑一轮后沙箱里是否如预期隔离；
  `合并回主仓库`在真实冲突下的表现（代码里逐条如实报错，但没有真造过一次冲突）。
- **流程说明**：本次仍未按约定先复制 `.backup/`，回滚基线是 git 提交 `e24ece2`。

---

## v0.3.8 · 2026-12-09（新增 Bot 实体：用 CLI 干活、在 Studio 里看内容；登录探测改造）

老板要求：创建入口分开——助手还是助手，「Bot」单独建；Bot 由 Trae / WorkBuddy / Claude / Codex / OpenCode 这类 CLI 干活，老板在 Bot Studio 里看它做了什么；Bot 跟助手一样能进任务、当主助手或辅助手，规则、长记忆、技能、插件都一样。

**Bot 实体**
- `AgentConfig` / `CreateAgentInput` 增加 `kind: 'assistant' | 'bot'`，老数据没有这个字段按助手算（不迁移）。
- 后端 `agents.create` 落 `kind`；`studio.ts` 校验：`kind=bot` 时 provider 不能是 `direct` / `local`，否则报错。
- 侧栏「+」改成下拉：`新建助手` / `新建 Bot（用 CLI 干活）`，Bot 入口走 `editing = 'new-bot'`。
- `CreateAgentView` 支持 `kind`：Bot 模式下标题/按钮/说明按 Bot 展示，模型下拉只列 6 个 CLI 驱动。
- 助手列表里 Bot 显示 `BOT` 标签（紫色）。
- 任务、派活、队列、规则铁律、长记忆、技能、插件全部复用现有机制，没有另建一套。

**WorkBuddy 登录探测改造**
- `ProviderAdapter.status(force)`：老板点「探测」时 `force=true`，绕过 `loginCache`（原来 3 分钟缓存，登录完立刻探测仍显示旧结论）。
- `--version` 与登录探测 `-p` 并发跑（原来串行，等待时间叠加导致前端先超时）；`--help` 清单只在模型列表为空时才跑。
- `Catalog` 单驱动探测上限 16s → 30s，超时提示保留。

**证据与限制**
- 本机 `codebuddy --help` 没有 `status` / `whoami` 子命令；`~/.codebuddy` 下只有 `user-state.json`（启动计数），没有账号凭据文件。所以"读本地痕迹判断登录"这条路不成立，登录仍只能靠真发一次极小请求判断——如实说明。
- `npm run typecheck` 过、`npm test` 95 项全过。
- **未验证**：装包后 Bot 创建/列表标签的实际界面效果；登录探测改造后是否能让"登录后立即探测"正确变成已登录（需要先把 CLI 登录成功才能验）。
- **流程说明**：本次仍未按约定先复制 `.backup/`，回滚基线是 git 提交 `27dbf55`。

---

## v0.3.7 · 2026-12-09（交付与验收分成两步：先本人自检，主助手才验收）

老板要求：**先让队员自检自修，自检通过后主助手才做负责人验收；两件事不许同时进行、交叉干扰。**

新增状态 `selfcheck`（自检中），派活状态机从
`todo → doing → review` 改为 `todo → doing → selfcheck → review`：

- `assignments.markDeliveryEnded(completed)` 不再直接置「待验收」，改置「自检中」；
- 新增 `AssignmentStore.submitSelfCheck()`：只有被派的人能提交，提交后转「待验收」；
- 新增工具 `submit_selfcheck`（direct 驱动）：带 evidence（对照哪几条标准、跑了什么、修了什么）；
- `reviewAssignment` 在「自检中」直接报错，提示等对方提交自检，不许抢着验收；
- 派活消息正文写明：做完先自检，再 `submit_selfcheck`，状态才转待验收；
- `team_status` 增加「自检中 N」，界面 `OPEN_ASG` 与状态标签/颜色补 `selfcheck`（自检中）；
- `agentRules.CORE_DISCIPLINE` 增加第 5 条：交付与验收分两步走，主助手在对方自检期间不许验收、不许插手、不许同时自己做同一件事。

测试：`team.test.ts` 更新为「跑完必须停在自检中、主助手提前验收被拒、别人不能代提交、本人提交后才可验收」；新增断言覆盖代提交拦截。`npm run typecheck` 过、`npm test` 95 项全过。

**未验证**：没有在真实模型上端到端跑一轮"派活 → 自检 → 验收"的完整对话。

**流程说明**：本次改动没有按约定先复制 `.backup/`，靠 git 基线回滚（改动前基线提交 `602f7a5`）。

---

## v0.3.6 · 2026-12-09（把 `undefined` 堵死：工具参数统一取值）

v0.3.5 只堵了 `send_message` / `remember` / `knowledge_write` 三个写操作和 `mailbox.enqueue`，
工具卡片标题等地方仍可能显示 "undefined"。本版做统一收口：

- 新增 `argStr()`：工具参数缺省 / `undefined` / `null` 一律当空串，不再走 `String(undefined)`。
- `direct.ts` 里所有 `String(args.x)` 全部替换为 `argStr(args.x)`（含工具摘要：`发消息给 xxx`、`记住：xxx`、
  `派活给 xxx`、`查知识库：xxx` 等），界面上不会再出现 "发消息给 undefined" 这类标题。
- 校验仍保留在出口：`send_message` 正文为空不发、`assign_task` 三要素缺一不派、`remember` / `knowledge_write` 空内容不写、
  `mailbox.enqueue` 拒收空正文。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过。
- **未端到端复现**：没有让真模型再漏一次参数来验证拦截效果；改动是同步取值/校验分支。

---

## v0.3.5 · 2026-12-09（修"undefined"消息：正文缺失不再发出去）

### 现象

老板截图：助手「游戏程序」收件箱里出现一条正文只有 `undefined` 的消息；它没有凭猜处理，而是去查历史，
结果查到的是 03:09 的旧消息（"批准做纯调研"），据此判断"最新指令是批准调研，继续执行"——**这是错误行动，比空消息更糟**。

### 根因

`send_message` 的参数处理是 `String(args.text)`：模型漏传 `text` 时，`String(undefined)` 得到**字面字符串 "undefined"**，
原样入队发给对方。同类隐患还有两处：`remember` 会写入空记忆、`knowledge_write` 允许空标题空正文。

### 改法

- `send_message`：`to` / `text` 都做非空校验；正文为空或字面 `undefined` / `null` 时**不发**，返回错误让模型重写。
- `remember`：内容为空不写，返回提示。
- `knowledge_write`：`title` / `body` 任一为空不写。
- `mailbox.enqueue` 兜底：正文为空或字面 `undefined` / `null` 直接拒绝入队（挡住其它调用方产生同类消息）。

### 会不会造成混乱

- 会。已实测发生：对方收到 `undefined` → 去翻历史 → 翻到旧指令 → 按旧指令继续干。
- 不会导致崩溃或数据损坏，但会污染上下文、浪费一轮，并可能让助手朝错误方向执行。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过。
- **未验证**：真实模型再漏传参数时的端到端表现（校验逻辑是纯同步分支，风险低）。

---

## v0.3.4 · 2026-12-09（所有助手统一注入「铁律」：不欺骗 / 不想当然 / 实事求是 / 严谨谨慎）

### 老板反馈与代码上的根因

反馈：助手回答"有哪些插件、多少个"时凭印象报数（说只有 3 个 MCP 插件，漏了 8 个游戏技能包），事后自己也承认"没核对就回答了"。

排查出三个真问题：

1. **规矩有两套，CLI 助手只吃到一套。** `direct.ts` 每轮往系统提示塞 37 条工作规矩（含"实事求是"），
   但 Claude / CodeBuddy(WorkBuddy) / QwenWork / Codex / Trae / OpenCode / ACP 这些 CLI 路径只拿到
   `agent.instructions`——建助手那一刻写死的 16 条，运行时那 37 条根本传不过去。
2. **静态规矩改不动老助手。** `buildAgentRules()` 的结果在 `agents.create` 时写进 `instructions` 存库，
   之后改代码不追溯，老助手的规则永远停在创建那天。
3. **规矩太"原则"，缺可执行判据。** 原文第 1 条只说"不猜"，没写"报清单/数量前必须查全量"，
   模型可以一边自认守规矩、一边凭印象报数。

### 改法

- 新增 `src/backend/agentRules.ts`：452 字的 `CORE_DISCIPLINE`，四条铁律 + 回答前自检三问。
- **每一轮、所有服务商都注入**（与建助手时写死的段落无关，老助手同样生效）：
  - direct：系统提示第一项；
  - claude / codebuddy / qwenwork：`--append-system-prompt` 用「铁律 + 角色」，铁律在前，12k 截断也丢不掉；
  - codex：`thread/start` 的 `developerInstructions`；
  - trae：拼在每轮提示词最前面（这版 `exec` 没有 system prompt 参数）；
  - opencode / plainCli / ACP 自定义助手：拼在 prompt 最前面。
- `buildAgentRules()` 第 1、2 条同步改写（不欺骗、不想当然 + 报数量前先取全量 + 自检三问）。
- `team.test.ts` 断言跟着改成新措辞。

### 验证

- `npm run typecheck` 过；`npm test` 95 项全过；实测 `withDiscipline()` 输出 452 字，含「不欺骗」「自检三问」。
- **未验证**：真模型在长会话里是否 100% 守规矩。提示词只能提高遵从概率，不能保证；
  能保证的只是"每一轮都把这些规矩送到模型面前"。

---

## v0.3.3 · 2026-12-09（认独立 CodeBuddy CLI / WorkBuddy）

- **装了 `codebuddy.exe` 却探测不到**：`findWorkBuddy()` 原先只认 WorkBuddy 桌面版里那份
  `resources/app.asar.unpacked/cli/dist/*.mjs`（要用桌面版自带 node 跑）。现在先认独立 CLI：
  `BOT_WORKBUDDY_EXE` / `BOT_CODEBUDDY_EXE` → `%LOCALAPPDATA%\codebuddy\bin\codebuddy.exe` → PATH 里的 codebuddy，
  命中就直接跑 exe（`standalone: true`），桌面版那条老路仍在，作为回退。
- **卡片上那句「这个 CLI 是精简版…登录不了，暂不能当驱动」删掉了**：那是给旧 lite 脚本写的。实测独立 CLI
  `codebuddy -p "只回复：OK"`（2.190.0）返回 `Authentication required. Please use /login command`（exit 0）——
  CLI 本身能跑，只差登录。`--help` 里 `-p/--print`、`--output-format`、`--resume`、`--model`、`--acp`、
  `--append-system-prompt`、`--max-turns`、`-w/--worktree` 都在，参数体系和适配器一致。
- **登录**：仍然只能在交互模式里输 `/login`（这版没有 login 子命令，桌面版登录不共享）。「去登录」按独立 exe 起终端。
- **验证**：`npm run typecheck` 过、`npm test` 95 项全过；实测 `findWorkBuddy()` 返回
  `{ cli: "C:\\Users\\Administrator\\AppData\\Local\\codebuddy\\bin\\codebuddy.exe", standalone: true }`，
  `findTraeCliExe()` 返回 `D:\TraeCLI\bin\traecli.cmd`。
- **未验证**：`/login` 之后的真实对话（老板还没登录），所以第一次跑通的意义上仍属"未实测"。

---

## v0.3.2 · 2026-12-09（安装即有：并行隔离 + diff 批注回传；Trae 登录按钮修好）

### 打包内容

- **任务隔离副本（git worktree）**：一任务一分支一副本，助手在副本里改，主仓库不动；任务内派活沿用同一个副本。
- **diff 行内批注回传**：任务页「代码改动」抽屉，按行看改动、按行写批注，一键整批发回执行者。
  （实现细节与实测过程见下面 2026-12-09 那一节，本次只是把它打进安装包。）

### 本版新增修复

- **Trae 卡片没有「去登录」按钮**：`providers.ts` 里给 trae 标了 `unusable`（旧结论"企业向构建、个人登录被拒"），
  界面只要看到 `unusable` 就只显示一句灰字、不渲染安装/登录按钮。实测本机 `traecli 0.219.0` 是 `installation: public`，
  这条旧结论不成立，已删掉并改写说明，按钮恢复正常。
  「去登录」现在按探测到的绝对路径起终端（`"<traecli>" login`），不吃"新终端 PATH 有没有刷新"的运气。
- **trae.ts 用 `-p` 调不通**：这一版 `-p` 是 `--profile`（配置档），实测 `traecli -p "say hi"` 报
  `invalid value 'say hi' for '--profile'`（exit 2）。改为官方非交互入口 `traecli exec`：
  `exec <提示词> --json -o <临时文件> --cd <工作目录> --skip-git-repo-check --color never`，
  全权档加 `-y`，其他档 `--permission-mode auto`。
  实测两个坑已避开：exec 不接受 `permission-mode=default`；`--sandbox` 与 `--permission-mode` 不能同时给。
- trae 这版不认「跨轮接历史」，改为把最近 12 条对话拼进提示词（每轮不再失忆）。
- 回答取 `-o` 文件为准，`--json` 只做尽力流式（认不出事件格式就静默，不重复吐字）。
- `detect.ts` 认 `TRAECLI_INSTALL_DIR` / `TRAECLI_STATE_DIR`（官方脚本的自定义安装位置），
  不再只能找 `%LOCALAPPDATA%\Programs\TraeCLI\bin`。

### 验证

- `npm run typecheck` 通过；`npm test` 95 项全过；`npm run build` 通过。
- traecli 参数实测：`exec ... --permission-mode auto` 参数被接受，当前卡在**未登录**
  （报 `headless Codebase Git authentication failed`，域名 code.byted.org 解析不到）。点「去登录」后需再实测一轮。
- **未验证**：登录后 exec 的实际输出事件格式、以及个人账号能否跑通 headless（这版仍可能要求企业 Codebase 认证）。

---

## 任务隔离副本（git worktree）+ 改动行内批注 · 2026-12-09

老板看过 Orca（stablyai/orca）后要求「咱也增加一个这个功能」，确认档位是**隔离副本 + diff 批注回传**，
粒度**按任务**（一个任务一个副本，任务内多个助手共用）。另一个问题「Trae / WorkBuddy 能不能像 Claude Code 一样」
查证结论是**早就接好了**（`providers/trae.ts`、`providers/workbuddy.ts`），本次没动。

### 改动

新增 `src/backend/worktrees.ts`：

- `git worktree add` 建副本，路径 `<数据目录>/worktrees/<taskId>/<仓库名>-<hash>`，分支 `botstudio/<taskId>-<hash>`；
  已存在就复用，删过的副本重建时接回原分支（之前的提交不丢）。仓库还没有提交时如实报「先提交一次」。
- 建不出来一律返回原因（不是 git 仓库 / 仓库没提交 / 目录被占用），不假装成功；`list` 里把跳过的文件夹和原因列出来。
- `git diff HEAD` + `git ls-files --others --exclude-standard` 解析成按行的结构：含新文件、rename、删除、二进制；
  单次最多 3000 行、单个新文件最多 400 行，超出标 `truncated`。
- 批注落库到新表 `diff_notes`；`compose()` 拼成「文件:行 + 当前这行 + 批注正文」的指令，回传后标记 `sent`。

接线：

- `channels.send` 改为 async：派活前 `worktrees.ensure()`，副本路径写进任务提示词；副本目录记到「投递 → 目录」。
- 老板直接跟任务负责人聊天（`chat.send`）时也会 `isolateForAgent()`：是负责人（或那任务唯一的活人）就用那个任务的副本。
- 隔离只影响「命令与文件工具 + 提示词里的工作目录」：新增 `TurnInput.cwd`，内置模型按它跑工具、并在系统提示词第 4 条写明
  「这一轮在任务隔离副本里干活」。**助手自己的记忆、技能、知识库仍在 `agent.workspacePath`**（不跟着副本走，避免丢记忆）。
- `runtime` 新增 `cwdForDelivery` / `inheritCwd` / `activeCwd`：任务里派生的活动（`send_message`、`assign_task`、开线程）
  继承同一个副本目录。**只传给内置模型（direct）**——CLI 助手的工作目录决定 `--resume` 的会话归属，中途换目录会让会话找不到，
  所以 Trae / Claude / WorkBuddy 这类靠提示词里的绝对路径干活（任务提示词已写明副本路径）。
- 新 API：`worktrees.list / ensure / remove`、`tasks.diff`、`diff.notes.list / add / remove / send`；
  发批注走 `channels.send`，和老板自己打字是同一条路。
- 界面：任务页新增「代码改动」按钮 → 右侧抽屉：分支与副本路径、改动量、按文件折叠的逐行 diff、行上「批注」、
  批注列表与「发回执行者（n 条）」。中英文案已补，样式只新增 `.diff-*` 一组（未改原有用 `//` 注释）。

### 验证

- 真跑 git（临时仓库，不碰项目自己的 git）：建副本 → 二次调用复用不重建 → 改 1 行 + 加 1 行 + 新建文件，
  统计 `+4/-1`、文件列表 `modified:app.ts` / `untracked:new-file.md` → 批注回传文本正确 →
  删副本后目录消失、**主仓库文件内容未被改动**。
- 新增 `src/backend/worktrees.test.ts` 3 个用例：完整流程、非 git 文件夹如实跳过、diff 解析（rename / 删除 / 二进制 / 行号）。
- `npm run typecheck` 通过；`npm test` 95 项全过；`npm run build` 通过。
- **未验证**：桌面程序里手动点开抽屉的最终显示效果——本轮只做了类型检查、单测、构建和 git 实测，没有启动界面逐屏看。

---

## 建模工艺技能包 5 个插件 · 2026-12-08

老板要「更多的建模插件」。按定好的红线做成**纯技能包**：不装工具、不下载任何东西、不写 `requires`，
只给能直接执行的作业说明书 + Blender Python 脚本 + 验收标准。5 个独立可装，都放 `paid-plugins/`（不进公开仓库）。

### 新增插件（均在 `paid-plugins/`）

| id | 名称 | 内容 |
| --- | --- | --- |
| `model-character` | 角色建模与绑定 | 单位/比例/朝向四定、面数预算、骨骼层级与命名、自动权重脚本、6 个必查位置（腋下·肘·膝·胯·手指·面部）、逐项验收表 |
| `model-uv-texture` | UV 拆分与 PBR 贴图烘焙 | texel density 先算再拆、接缝与硬边规则、按角度标接缝+unwrap+pack 脚本、密度与利用率计算、Cycles 高模烘低模参数、贴图命名与色彩空间表 |
| `model-optimize` | 低模 / 硬表面 / LOD 优化 | 预算表、优化顺序（材质→合批→减面→LOD→剔除）、Decimate/Planar 适用与禁忌、硬表面倒角与 Boolean 清理、LOD 比例与切换距离、场景体检脚本 |
| `model-prop-scene` | 道具与场景搭建 | 真实尺寸锚点表、模块化 Kit 规矩、贴地/只绕 Z 旋转/禁非均匀缩放、lightmap 第二套 UV、贴地与场景审计脚本 |
| `model-qc-export` | 模型质检与 glTF / FBX 导出 | 命名前缀与单位约定、**一段质检脚本**（命名/变换/拓扑/材质/贴图色彩空间/骨骼影响数），输出 JSON 且 error 非零退出；glTF 与 FBX 导出参数表、导入引擎后三查 |

### 验证（本机 Blender 4.5.17 LTS 实跑）

- `qc.py` 从 SKILL.md 原文抽出直接跑：干净场景 **PASS、退出码 0**；故意做脏的场景（改名 `bad name`、
  负缩放、颜色贴图设成 Non-Color、孤顶点）**FAIL、退出码 1**，5 条 error + 1 条 warn 全部命中预期。
- 其余脚本逐条实跑通过：`unwrap + average_islands_scale + pack_islands`、`uv.select_overlap`、
  `uv.lightmap_pack`、`shade_auto_smooth(30°)`、Decimate collapse、`ARMATURE_AUTO` + 权重
  clean/limit4/normalize、texel density 计算、批量贴地、场景三角面统计。
- glTF 导出 7,488 字节、FBX 导出 19,196 字节，均成功。
- 实测中修掉两处 Blender 4.5 不认的写法：`uv.lightmap_pack` 的 `PREF_CONTEXT` 只有
  `SEL_FACES / ALL_FACES`（没有 `ALL_OBJECTS`），`PREF_MARGIN_DILATE` 已不存在；
  贴地脚本补了 `view_layer.update()`（否则紧接着读 `matrix_world` 拿到旧值，会把已贴地的物体误报悬空）。
- `node scripts/check-plugin-policy.mjs` 通过；市场 20 个插件全部打包上传。

### 发布结果

- `node scripts/publish-market.mjs --upload` → `root@43.139.206.9:/root/botstudio-market/public`，共 21 个文件。
- 远端 `index.json` 共 **20 个插件**；5 个新条目均 1.0.0，包体 8,158~14,327 字节，
  HTTP 200 且实际字节数与索引 `size` 完全一致。

### 未做 / 未验证

- 没在 Bot Studio 界面里点「安装」装这 5 个插件（本机已开着一个实例，第二个实例拿不到锁），
  只验证了包结构与市场分发。
- 质检脚本在**带骨架 + Shape Key + 多 UV** 的完整角色上没跑过（只在立方体/球体场景验证逻辑）。
- 导出参数表里的 Unity / UE 导入结果未实测，只按官方参数口径写死。
- 烘焙脚本（`model-uv-texture` 的 `bake.py`）未实跑：要高低模一对资产才有意义，本机没有现成高低模。

---

## Blender 插件改为「只检测不下载」0.2.1 · 2026-12-08

老板决定：**市场不再提供任何工具包下载**，Blender 与 uv 也改成提示用户自己装。

- `game-mcp-blender` 0.2.1：`blender` / `uv` 两个依赖去掉 url / sha256 / size，改为「PATH 里找命令 + 常见安装路径」检测；`note` 里直接给官方与国内镜像的下载地址（Blender 4.5.17 官方 zip + sha256、uv 的安装说明）。
- SKILL.md 相应改口径：不再假设 Blender 装在 `<数据目录>/tools/`，改成「你自己装 + 加进 PATH」，故障表对应改写。
- 市场服务器 `public/tools/` 已清空：`blender-4.5.17`、`uv-0.13.13`、`ghidra_11.3`、`apktool` 四个包全部删除。
- 后端「自动下载安装」能力（`toolchain.ts` 的 url/sha256 分支、进度条、`tools/bin` 命令壳）保留但市场上已无插件使用，后续要恢复只需往清单里加 url。

验证：远端 `game-mcp-blender 0.2.1`（8,370 字节），2 个依赖均无下载地址；`public/tools/` 已空。

---

## REA 逆向插件 + 依赖"只检测不下载"模式 · 2026-12-08

老板要求：把 GitHub 上的 REA（`morluto/rea`）核心逆向能力做进插件市场；**工具一律不随插件打包**（IDA 是商业授权、Ghidra 太大），插件只负责「检测本机有没有 + 提示怎么装」；REA 仓库里有用的内容（工具调用、经验、例子）**一条都不能删**。

### 改了什么

- `ToolRequirement` 增加**只检测型**依赖：`url` / `sha256` 变为可选；新增 `commands`（在 PATH 里找命令）、`paths`（候选绝对路径，支持 `%VAR%` 与 `~`）、`envs`（读环境变量）、`envName`（检测到后注入给 MCP 的变量名，如 `REA_ADB_PATH`、`GHIDRA_INSTALL_DIR`）。
- `toolchain.ts`：只检测型不下载、不进安装队列；`status()` 返回 `manual: true`，`envFor()` 会把命中路径注入 MCP 环境变量；对这类依赖调 `install()` 直接返回「需要你自己装：<说明>」。
- 插件页：依赖列表里只检测型标「需你本机自备」，不出现下载按钮，缺工具时直接显示安装说明。
- `mcpHost.ts`：`.cmd` / `.bat` 改用 shell 启动。新版 Node（CVE-2024-27980 之后）不允许直接 spawn 这类脚本，`npx` 系的 MCP（REA 就是 `npx rea-agents mcp`）会 `EINVAL` 起不来。
- 新插件 `paid-plugins/sec-rea`「REA 逆向工坊」1.0.0（按项目红线放 paid-plugins，不进公开仓库）：
  - MCP：`npx -y rea-agents mcp`，npm 走 npmmirror，`REA_ANALYSIS_PROVIDER=ghidra`。
  - **原样保留** REA npm 包里的 `skills/reverse-engineer-anything/`（SKILL.md + 6 个 references，共 73KB）以及 `LICENSE`、`THIRD_PARTY_NOTICES.md`、`DISCLAIMER.md`、`README.md`。
  - 13 个依赖全部只检测：python、java、ghidra、ida、apktool、jadx、adb、frida、mitmdump、tshark、yara、binwalk、sigrok-cli。

### 验证

- `rea mcp` 实测：握手成功（rea 6.7.0），`tools/list` 返回 **207 个工具**；`rea capabilities` 能识别 ghidra provider。
- 本机依赖检测实跑：python / java / apktool / adb / frida 命中并注入 `REA_APKTOOL_COMMAND`、`REA_ADB_PATH` 等；ghidra / ida / jadx / tshark / yara / binwalk / sigrok-cli 正确报缺并给出装法。
- 插件打包 138,402 字节（上限 5MB），已发布：远端 `sec-rea 1.0.0`，13 个依赖全部「需自备」、0 个自动下载。
- `check-plugin-policy` 通过；`npm run typecheck` 通过。

### 未做 / 未验证

- `npx -y rea-agents mcp` 经 mcpHost 的 shell 分支端到端启动没实测（只验证了 `node scripts/rea.mjs mcp` 这条等价路径；npx 首次启动要下 148 个包，约 2 分钟）。
- 只检测型依赖**不校验版本**（本机 java 是 11，Ghidra 11.3 要 21，界面仍显示 ready）。
- Ghidra（424MB）与 apktool（22MB）此前已上传到市场服务器 `/tools/`，本插件不再引用，留作备份。

---

## 插件依赖工具链 + Blender 插件 0.2.0 · 2026-12-08

老板的要求：插件市场里选中插件后，它依赖的工具也一并装好，之后模型通过 MCP/CLI 操控工具。这一版先把 **Blender** 打通。

### 为什么不是"把 zip 塞进插件包"

- 市场包硬上限 5MB（`pluginMarket.ts` 的 `MAX_BUNDLE_BYTES`，含大小 + sha256 校验）；Blender 4.5.17 便携 zip 是 **398,351,060 字节**，物理上塞不进去。
- 改为：清单只写「下载地址 + sha256 + 大小」，插件装好后自动下载 → 校验 → 解压 → 复检 → 记状态。用户不用自己找 Blender，效果等于"装插件把工具也装好"。
- **实测自家市场服务器下行只有 46–142 KB/s**（400MB 要 45~140 分钟，不可行），所以清单地址改用国内镜像（南大镜像 37.8 MB/s，10 秒下完，文件字节与官方 sha256 完全一致）。两个工具包仍上传到了市场服务器 `public/tools/`（`blender-4.5.17-windows-x64.zip`、`uv-0.13.13-windows-x64.zip`）作为备份/离线源。

### 改了什么

**后端**

- 新文件 `backend/toolchain.ts`：依赖检测（磁盘 + `installed.json`）、下载（流式写盘、进度回调、30 分钟总超时 + 120 秒无数据超时）、sha256 与大小校验、zip 解压（优先用 Windows 自带 bsdtar，失败退 `Expand-Archive`）、顶层目录拍平、`<exe> --version` 复检、生成 `tools/bin` 命令壳（blender / uv / uvx）。
- `plugin.json` 新增 `requires` 字段（`types.ts` 的 `ToolRequirement`：id / name / version / url / sha256 / size / exe / expect / shims / optional / note）；`url` 支持 `@market/` 前缀，跟着「设置 → 插件市场地址」走。
- `studio.ts`：新 API `plugins.tools`（状态快照）、`plugins.tool.install`（手动/重试）；市场安装与本地安装后自动开装缺失依赖；`tools/bin` 加进 `setExtraPaths`；新事件 `tools-changed` 推进度。
- `plugins.ts`：起 MCP 时注入 `BOT_TOOL_<ID>` = 可执行文件绝对路径（只注入已装好的）。
- `mcpHost.ts`：spawn 改用 `cliEnv()`。之前 `setExtraPaths` 对 MCP 进程根本不生效，插件装好的 `uvx` 会找不到。
- 市场侧：`pack-plugin.mjs` 与服务器 `server.mjs` 的索引条目带上 `requires`；`server.mjs` 放行 `/tools/`（工具体包）。顺手修了 `publish-market.mjs` 的老问题：`scp` 用 `stdio: 'inherit'` 时 `execFileSync` 返回 null，`--upload` 最后一步会崩。

**插件 `game-mcp-blender` → 0.2.0「Blender 建模工坊」**

- MCP 从旧包 `uvx blender-mcp`（PyPI 上停在 2.0.0）换成 `uvx --from mcp-for-blender mcp-for-blender`；项目 `ahujasid/mcp-for-blender` 37,721★、最后提交 2026-12-04。关掉遥测与 MCP 侧更新检查，PyPI 走清华镜像。
- 依赖：Blender 4.5.17（官方 sha256）+ uv 0.13.13；只做 Windows x64。
- 新增 `skills/blender/SKILL.md`：MCP 通道 / headless 通道、导出 glb 的脚本模板、交付口径（面数/命名/单位）、故障对照表。

**界面**

- 插件页卡片显示依赖与状态；详情页有进度条、失败原因、手动下载 / 重试；进度靠 `tools-changed` 事件实时刷新。

### 验证（都真跑过）

- `uvx --from mcp-for-blender mcp-for-blender`：握手成功（5.2s），`tools/list` 返回 12 个工具（系统 uvx 与插件装好的 uvx 0.13.13 各测一次）。
- 端到端：按插件清单把两个工具装进 `D:\mybot\BotStudio-data\tools`——Blender 19 秒、uv 5 秒，均 `ready`；`blender.exe --version` 输出 `Blender 4.5.17 LTS`；`uvx --version` 输出 `0.13.13`。
- 真干活：`blender -b -P export-test.py` 新建立方体并导出 glb，产出 1732 字节、1 个物体。
- 新增 `toolchain.test.ts` 4 项（正常安装 + 命令壳 + PATH 注入、sha256 不符拒绝、大小不符拒绝、清单非法）；`npm test` 92 项全过；`npm run typecheck` / `npm run build` 通过。
- 市场：`game-mcp-blender` 0.2.0 已发布（8350 字节包），远端 `index.json` 带 `requires`，`/tools/` 下两个包 HTTP 200 且大小正确。

### 未做 / 未验证

- macOS / Linux 的 Blender 便携包（本次只做 Windows x64）。
- 用户机器上**没有 Python** 时，`uvx` 会去 GitHub 拉 CPython，国内可能很慢或失败——本机已有 Python 3.12/3.14，这条路径**未验证**；SKILL 故障表里写了应对办法，后续可考虑把 Python 也纳入依赖。
- `mcp-for-blender` 的 12 个工具里，`generate_3d/image/video`、`generate_gaussian_world` 依赖第三方服务，未逐个验证。

---

## 团队调度 B 档 + 插队三修 · 2026-12-08

接着 A 档做老板要的两块：B（派活级编排，让"谁手上还有什么"变成事实）+ ③（插队那轮的三个串台问题）。

### 改了什么

**B：派活状态（新表 `assignments`）**

- 新文件 `backend/assignments.ts` + `db.ts` 建表：`id / task_id / assigner_id / assignee_id / title / spec / status / delivery_id / evidence / note / …`。
- **状态由系统写，模型改不了**：`assign_task` 建一条（待做）并把指令送进对方队列 → `runtime.#run` 开跑这条投递时置**在做** →
  跑完置**待验收**（失败/被打断回到待做，原因写进备注）→ 主助手 `review_task` 才置**已收**或**打回**。
  钩子走 `RuntimeDeps.assignmentHook`，runtime 不直接依赖 AssignmentStore。
- 新工具（`providers/direct.ts` 的 toolSpecs / `#summarize` / `#dispatch` 三处都加了）：
  - `assign_task{to,title,spec,task?,priority?}`：正式派活，指令正文带编号 `[派活 asg-xxx]`，验收标准一起带过去；
    规则改成"派活用 assign_task，普通沟通才用 send_message"（规则 5 / 10d / 34）。
  - `review_task{id?,agent?,verdict,note?,redo?}`：pass → 已收；reject → 打回并默认重新排队（新投递挂回同一条派活）。
    没到"待验收"的直接报错，不能跳状态。
  - `hold_team{cancelQueued?,note?}` / `resume_team`：全员暂停（跑完当前回合即停，可选撤掉排队中的活）/ 全员继续。只动别人，不动发起人。
  - `team_status` 每行补「派活：待做 X / 在做 Y / 待验收 Z」，下面再列它手上还没交的活（标题 + 状态）。
- 系统提示加规则 34–37（派活用 assign_task、先验收再回老板、全队停/继续用 hold_team/resume_team、派活前先看派活进度）。
- 界面：队列页每个助手顶部多一组「派给它的活」（状态标签 + 打回原因），`assignments.list` 命令 + 中英文案。

**③：插队那轮的三个问题**

1. **插队那轮不再触发上下文压缩**：`chat.send` 的 `front` 落到消息上（`Message.front`），`runtime.#run` 里 `maybeCompact` 前判断跳过。
2. **打断文案区分原因**：`runtime.interrupt(agentId, reason)`，老板按停 →「这一轮被老板按停」、插队 →「被老板插队打断」、
   队友 `interrupt_agent` →「被队友 X 打断」，落库错误与系统提示同一口径。
3. **队友留言不许当老板指令**：系统提示「谁在说话」补一条硬规则——一轮里同时出现老板新指令和队友交活/派活时，只执行老板这条，
   队友的活留到这一轮做完再处理，不许顺手改方向。

### 没做 / 没验证

- 派活的**真实多助手跑一轮**（真接口 + 两个助手来回）没有端到端跑过，只用单元测试驱动了状态机与入队/打回。
- 「插队那轮跳过压缩」只验证了 `front` 标记能落库、runtime 有判断；真正的压缩跳过没构造大历史跑。
- 队列页「派给它的活」没人工点测（本机开着 Bot Studio，第二个实例拿不到锁）。
- `hold_team` 只暂停队列，不打断正在跑的一轮（按设计：让它跑完再说）。

### 验证

- `npm run typecheck` / `npm run build` 通过；`npm test` **88 项全过**（新增 5 项：派活状态推进、打回重排、不能跳状态、全员停/继续、插队标记）。
- 改动前原件：`.backup/20261208-141406-B派活状态与插队修复/`。

### 发版

- 提交 `ca6b12a`；Windows 重新打包替换 Release v0.3.1 的 exe / blockmap / latest.yml，mac 触发 build-mac（tag=v0.3.1）覆盖。

---

## 团队调度 A 档：修打断队首 + 队友状态可见 + 队列分组 · 2026-12-08

老板看完三张截图后问「队列功能看不明白、主助手派活的逻辑有问题」，确认按 **先 A 后 B** 走，A 档先落地。

### 改了什么

- **修 bug：打断后的新指令排到队尾**（`providers/direct.ts` 的 `interrupt_agent`）。
  原来 `interruptAgent()` 之后用普通 `sendMessage(instruction)`，排到队尾；被打断的回合收尾时 `kick` 取的是"最早的排队项"，
  于是**它立刻捡起旧活继续干，新方向反而排在后面**——等于白打断。现在 instruction 用 `priority: 'high'` 插到队首。
- **队友状态进系统提示**（`studio.ts` 的 `teammates` + `direct.ts` 的 `mateLine`）：
  名单从「名字 + 一句话」变成「名字（在忙/空闲/等你拍板，待办 N 条，正在做：…）」，每次开回合现取。
- **新只读工具 `team_status`**：返回全队实时状态，派活/打断/决定全队停不停之前先用它。
- **提示词补两条**：32）派活前先看 team_status，别凭印象；33）打断必须写 instruction，它会插到对方队首。
- **队列页分三组**（`QueuePanel.tsx`）：正在跑 / 接下来要做 / 历史记录（默认折叠）。
  原来是一条把历史也混在里面的流水账，真正待办被压到最下面，所以"看不明白"。

### 没做 / 没验证

- **B 档（任务级编排）还没做**，老板要求 A 完了接着做。
- `interrupt_agent` 插队首这条**没有加自动化用例**（要脚本化模型跑两轮），改动是一行 `priority` + 文案，已按
  `runtime.ts` 的 `kick → nextQueued(ORDER BY position)` 逻辑人工核对。
- 界面分组**未人工点测**（本机已开着 Bot Studio，第二个实例拿不到锁）。

### 验证

- `npm run typecheck` / `npm run build` 通过；`npm test` **83 项全过**（既有"紧急消息可插到队首"用例覆盖了队列语义）。
- 改动前原件：`.backup/20261208-140517-团队调度A档/`（取自提交 59fe60b）。

### 发版

- 提交 `cec49b0`；Windows 14:09 替换 Release v0.3.1 的 exe / blockmap / latest.yml，mac 触发 build-mac（tag=v0.3.1）重新构建覆盖。

---

## 输入框支持粘贴 / 复制 / 剪切图片和文件 · 2026-12-08

老板：「还有 输入框可以粘贴复制 剪切图片和文件。」

### 改了什么

- **粘贴**（`ChatView.tsx` + `main/index.ts` 的 `studio:save-paste`）：
  - 截图（Win+Shift+S / 截图工具）在输入框里 Ctrl+V 直接变成附件：剪贴板里的 File 没有真实路径，
    先读成 base64（>30MB 拒绝）由主进程落到 `<数据目录>/transfers/paste-<时间戳>/<原文件名>`，
    并登记进 `allowedReadPaths`，之后预览、发送、复制都跟正常附件一致。
  - 资源管理里复制的**文件**（有真实路径）直接按路径当附件，不起临时副本。
  - 有文件时拦掉默认粘贴（避免往输入框里塞一串二进制/文件名）；只有文字时照常走原生粘贴。
- **复制 / 剪切**（`ChatView.tsx` + `main/index.ts` 的 `studio:copy-image`）：
  - 点一下附件 chip 选中（高亮描边）→ `Ctrl+C` 复制、`Ctrl+X` 剪切（复制后移除）、`Delete`/`Backspace` 移除。
  - 图片：走 Electron `clipboard.writeImage`，能直接贴到微信/Word/桌面；非图片：把**路径**写进剪贴板。
  - 渲染层另存一份内部"附件剪贴板"：粘回来时若剪贴板文字正好是他的路径，就还原成原附件（图片则粘成等价的临时副本）。
- **不抢键**：输入框里选中了文字、或正在打字时，`Ctrl+C/X`、`Delete` 仍归文字；删除附件只在没有文字选中时生效。
- 文案：中英文各 5 条（选中提示、已复制、已剪切、复制失败、粘贴失败）。

### 验证

- `npm run typecheck` / `npm run build` 通过；`npm test` **83 项全过**（本次只动界面与主进程 IPC，未新增后端用例）。
- 界面自检（`electron . --screenshot=...`）**未跑通**：本机已有一个 Bot Studio 在跑，第二个实例拿不到锁会直接退出，
  截不到图。粘贴/复制这条交互**未做人工点测**，需老板装上后实测一次。
- 改动前的原件：`.backup/20261208-131815-附件粘贴复制剪切/`（取自提交 0c0ff59）。

### 发版

- 提交 `df918f4`；Windows 13:29 替换 Release v0.3.1 的 exe / blockmap / latest.yml，
  mac 13:30 触发 build-mac（tag=v0.3.1），完成后覆盖 dmg / zip / latest-mac.yml。
- 打包说明：本机打包必须先设 `BOT_UPDATE_URL=https://github.com/mfy0706/Bot-Studio/releases/latest/download`，
  否则 electron-builder 报 `cannot expand pattern "${env.BOT_UPDATE_URL}"`。

---

## 队友互回改「交接单」+ 新增 read_teammate_message · 2026-12-08

老板确认"只做第 5 条"，并附安全条件：保留全文 + 给接收方查原文的工具。

### 改了什么

- **交接单**（`src/backend/runtime.ts`）：助手回队友不再整段转发，统一格式
  `[队友 X 回话] / 结论：<首行≤200字> / 正文节选（≤1500字，超了写明"还有 N 字没带过来"）`，
  并提示全文在谁的对话里、用什么工具查。全文仍完整存在发送方自己的线程里，压缩只发生在传输环节。
- **新工具 `read_teammate_message`**（`direct.ts` + `mailbox.searchAgentMessages`）：
  `{ agent, keyword?, limit? }` → 按关键词取对方最近 N 条回答（单条最多 6000 字），
  用来把交接单里省掉的细节补回来；名字或 ID 都能指定。
- **系统提示补一条**：队友回的是交接单，要细节就用工具查原话或读产物文件，别凭节选猜。

### 为什么安全

- 信息不丢：全文在发送方线程；接收方一条工具调用就能取回。
- 不累积：压缩只发生在"这次传话"，下一轮仍是新消息，不会像共享事实表那样把错误沉淀下来。
- token：团队来回时省的是整段长文那部分；短回答（<1500 字）完全不受影响。

### 验证

- `npm run typecheck` / `npm run build` 通过；`npm test` **83 项全过**。
  新增用例：交接单有结论/截断说明/明显短于原文；`read_teammate_message` 能取回被截掉的全文。

### 发版

- 提交 `b56ce1a`；Windows 替换 Release v0.3.1（13:00），mac 由 build-mac（sha b56ce1a）构建后覆盖 dmg/zip（13:07）。

---

## 记忆治理 + 来源标签 + 上下文预算可调 · 2026-12-08

背景：老板问"多助手团队任务会不会越用越错乱、还能不能省 token"。分析后按"先治错乱、再省钱"的顺序做了第一批。

### 1) 记忆写入与取值规矩（knowledge.ts）

- 注入系统提示的记忆块前面固定写清四条规矩：只记结论/数字/路径/待办；每条写清来源（老板说的 / 我验证的 / 队友转述的-未验证）；
  结论被推翻**不要删**，改写成「已废弃：被 <日期> 的 <新结论> 取代」；越靠后越新，和老板最新的话冲突时以最新为准。
- 没有任何记忆时也给这条规矩（引导第一次 remember 就写对格式）。

### 2) 消息来源标签 + 历史角色修正（runtime.ts / direct.ts）

- 历史消息加来源前缀：`[老板]` / `[队友 X 发来]` / `[自动化任务]`；**本轮触发的那条消息也带前缀**。
- 修掉一处会真串味的映射：以前队友发来的消息被当成 `assistant`（=自己说过的话），现在算 `user` 侧并标来源。
- 系统提示新增"谁在说话"的优先级：老板最高；队友的委派算任务但**不能推翻老板的约束**；队友转述只当未核实说法，先用工具验证。

### 3) 长期记忆搬到系统提示末尾（direct.ts / knowledge.ts）

- 以前记忆+技能索引拼在**用户消息**里，等于每轮都按新 token 计费；现在放在系统提示末尾（一轮里基本不变），
  能被服务商前缀缓存命中。技能仍只给索引、正文按 `load_skill` 取。

### 4) 上下文预算可调（types.ts / settings.ts / runtime.ts / direct.ts / SettingsPage）

- 新增设置 `contextBudgetChars`，默认 **32000 字**（范围 8000–200000），设置 → 其他 → 「上下文预算」可改。
- 历史按这个预算从最近往前装，装不下就停；单条上限 = 预算/8（默认 4k，留头尾并标"省略 N 字"）。
- 内置接口那侧同样用这个预算，不再写死 24k。

### 验证与发版

- `npm run typecheck` / `npm run build` 通过；`npm test` **82 项全过**。
  新增：队友留言标来源且算用户侧；记忆/技能索引改注入系统提示（原用例按新设计改写）。

### 发版

- 提交 `5ae60de` 推上 main；Windows 安装包替换 Release v0.3.1（11:37），
  mac 用 build-mac（ref=main，sha 5ae60de）构建后覆盖 dmg/zip/latest-mac.yml（11:43）。

---

## 修复：本地模型一行一直显示「检查中」· 2026-12-07

### 现象

- 局域网 Ollama 已经能聊了，但 设置 → 服务商 → 「本地模型」这一行永远停在
  「已安装：检查中… / 登录：无法探测 / 模型：检查中…」。

### 原因

- `providers.local` 复用了 `DirectProvider` 这个实例，而模型目录原来是拿 `p.id` 当行 id 的
  —— 于是 local 这一行的 id 变成了 `direct`（目录里出现两个 direct、没有 local），
  界面按 id 找不到这一行，就一直显示"检查中"的占位。

### 改动

- 模型目录改按登记表的 id 建行；`local` 单独一条分支（不再走 direct 的探测）：
  扫 11434 / 1234 与「其他模型服务器」里填的地址，有模型即「已安装 / 不需要密钥」，并列出模型名。
- 文案说清"本地"的范围：`local` 的描述改成「模型服务跑在这台电脑或同一局域网的另一台机器上都行」；
  本地模型配置页的提示与失败提示也按这个口径写。
- 保存接口后顺带刷新服务商目录（`saveAndRefresh`），状态不用等 20 秒缓存或手动点「扫描」。
- 验证：typecheck / build 通过；`npm test` 81 项全过（新增「目录里 local 这一行的 id 要真的叫 local」）。

#### 顺带说明

- 你截图里 `Ollama: fetch failed` 之类是"本机默认地址"的探测，Ollama 在局域网另一台时它本来就连不上，
  现在这一行只显示真正连上的服务。

---

## 修复：局域网 Ollama 用不了（fetch failed）· 2026-12-07

### 现象

- 老板的 Ollama 在 `http://192.168.200.197:11434/v1`（局域网，不是本机回环）。
  设置里能扫到 5 个模型，但助手一发消息就 `错误: fetch failed`。

### 原因

- `isLocalEndpoint()` 只认 localhost / 127.0.0.1 这类回环地址，`192.168.x` 不算"本地"；
- 于是选「本地模型」建助手、且没手动绑定接口时，地址回落到 `http://127.0.0.1:11434/v1` —— 那台机器上根本没有 Ollama，fetch 直接失败；
- 而且原始 `fetch failed` 没带地址，看不出打到了哪。

### 改动

- `isLocalEndpoint()` 扩到**局域网私有段**：10.x / 172.16-31.x / 192.168.x（Ollama 常跑在另一台机器上）。
- 「本地模型」的地址解析顺序改为：助手绑定的接口 → 地址像本机/局域网的接口（优先模型名对上的那条）
  → 设置 → 其他模型服务器里填的第一条 → `127.0.0.1:11434/v1`（[direct.ts](file:///e:/AIxiangmu/bot/studio/src/backend/providers/direct.ts#L789-L801)）。
- `providers.testModel` 同样按这个顺序找地址；连不上时直接告诉老板打的是哪个地址、该怎么改。
- 发消息连不上时，报错从 `fetch failed` 变成「连不上模型接口 http://…（原因）。如果是本机/局域网 Ollama，先去 设置 → 服务商 → 本地模型 测试」。
- 新建助手页判断"本机接口"同步支持局域网段；本地模型配置页底部的扫描结果只列连上的服务，连不上时给一句怎么改地址的提示。
- 验证：typecheck / build 通过；`npm test` 80 项全过（新增「没存接口时用设置里的模型服务器地址」）。

### 发版

- 提交 `08a3fde` 推上 main；Windows 安装包已替换 Release v0.3.1（09:26）。
- mac 的 build-mac（ref=main，sha 08a3fde）已派发，但 GitHub 的 macOS runner 一直在排队；等它跑完会自动覆盖 dmg/zip。

---

## 「本地模型」升为正式服务商（建助手下拉可选）· 2026-12-07

### 需求

- 老板：手动建助手的「服务商」下拉里没有 Ollama，只能到「接口」里找；要能在服务商里直接选。

### 改动

- 服务商登记表新增 `local`（本地模型（Ollama / LM Studio），`runImplemented: true`）：
  - 设置 → 服务商 里它按状态自动落到「已连接 / 其他服务商」，展开就是扫地址、选模型、**测试**、**保存为接口**（组件从原来的独立行改成 `LocalModelConfig`，挂在标准 `ProviderRow` 里）。
  - 默认服务商下拉也能选它。
- 后端：`providers.local` 复用同一个 `DirectProvider`；`#endpoint` 对 `local` 这样取地址：
  绑定接口 → 用它；没绑 → 用存过的第一条本机接口（localhost/127.0.0.1/0.0.0.0/::1）；再没有 → 默认 `http://127.0.0.1:11434/v1`（密钥为空）。
- 模型目录：`providers.catalog` 为 `local` 扫 11434 / 1234 与已填地址，有模型即「已连接」，列出模型名（不需要密钥）。
- `providers.testModel` 把 `local` 和 `direct` 同等对待（真发一句话）。
- 新建助手页：服务商选「本地模型」后，接口下拉只列本机接口；模型清单优先取该接口的 `/models`，没有接口时用目录里扫到的本机模型；测试按钮照常可用。
- i18n 增加 `local` 的中英文名。
- 验证：typecheck / build 通过；`npm test` 79 项全过（新增「服务商选本地模型，自动认保存过的本机接口，无密钥也能跑一轮」）。

### 发版（再次替换 0.3.1 安装包）

- 提交 `6f2428f` 推上 main；Windows 重打包替换 Release v0.3.1 资产（09:07），
  mac 用 build-mac（ref=main，sha 6f2428f）重打后覆盖（09:12）。

---

## 本地模型挪到「其他服务商」+ 手动建助手加「测试」· 2026-12-07

### 需求

- 老板纠正：本地模型的连接不该塞在「内置 agent（OpenAI 兼容接口）」里，应该在服务商列表的**其他服务商**里作为一个连接项。
- 老板补充：新建助手（手动注册）时，选完模型要有一个**测试**按钮；以前只有首次引导才有。

### 改动

- 撤销上一版在「内置 agent」里加的 Ollama / LM Studio 一键按钮与模型标签（那段配置恢复原样，只保留"密钥可留空"的提示）。
- 服务商 → **其他服务商** 里新增「本地模型（Ollama / LM Studio）」一行（`LocalModelRow`）：
  - 打开设置页自动扫一次本机（`localModels.detect`：11434 / 1234 + 已填的其他地址），显示发现了几个服务、各几个模型；
  - 可改地址、重新扫描；下拉选模型；**测试**（真发一句 `ping` 看有没有回答）；**保存为接口**（写成一条 `directProfiles`，密钥为空，并切成当前接口、把默认模型设成它）。
- 新增后端方法 `providers.testModel`：
  - `direct`：按地址/接口+模型真发一次最小 chat/completions（`max_tokens: 8`），返回 `ok` / `latencyMs` / 失败原因；
  - 其他 CLI 服务商：只做安装/启动探测，并如实说明"命令行驱动没法做无副作用测试"。
- 新建助手页（手动注册）模型行右侧加 **测试** 按钮（`CreateAgentView`）：选完接口/模型点一下就知道通不通；文案进 i18n（中/英）。
- 「内置 agent」编辑区里也补了一个 **测试** 按钮，改完接口/模型可以先测再保存。
- 移除上一版加在「其他模型服务器」上方的「本机检测」重复区块（功能已并入本地模型这一行）。
- 验证：`npm run typecheck`、`npm run build`、`npm test`（78 项全过，新增「测试按钮：真发一句话，模型有回答才算通」）。

### 发版（替换 0.3.1 安装包，版本号不变）

- 提交 `9a0e85c` 推上 main；Windows 重打包后替换 Release v0.3.1 的 `.exe` / `.blockmap` / `latest.yml`（08:41）；
  mac 用 `build-mac` workflow_dispatch（ref=main，sha 9a0e85c）重打后覆盖 dmg/zip/latest-mac.yml（08:47）。

---

## 支持本机 Ollama / LM Studio（无密钥接口）· 2026-12-07

### 需求

- 老板反馈：Ollama 装好后没有 API key，Bot Studio 用不了，要求支持。

### 改动

- 后端：新增 `src/backend/openaiCompat.ts` 的 `authHeaders()` —— **只有填了密钥才发 `Authorization`**，
  没填就不发这个头（以前硬拼 `Bearer ` 空串，本机服务会 401/被当成配错）。
- 去掉"必须有密钥"的硬判断，改成只需「地址 + 模型」：
  - `providers/direct.ts`：`probe()` 与 `runTurn()` 不再要求 `directApiKey`；请求头走 `authHeaders()`。
  - `catalog.ts`：内置接口的"已配置"只看地址与模型；登录状态显示「本机接口（无密钥）」。
  - `studio.ts`：工作流 LLM 节点、`providers.testDirect`、`profiles.models` 同样放行空密钥。
  - `compaction.ts`（上下文压缩）与 `usage.ts`（余额）跟着改：无密钥时不做官方余额查询，如实说明"本机接口没有官方余额"。
  - `main/index.ts`：headless 状态里的 `brainConfigured` 改为看地址+模型；`renderer/App.tsx` 首屏判断同步。
- 界面：
  - 设置 → 服务商 → 内置 agent（OpenAI 兼容接口）里加了两个一键按钮 **Ollama（11434）** / **LM Studio（1234）**：
    点一下自动填地址、清空密钥，并把这个服务上的模型列出来，点模型名就填进「模型」。
  - 密钥框提示「线上服务填密钥；本机 Ollama / LM Studio 留空即可」；全局设置弹窗与首次向导的密钥框同样提示留空。
  - 首次向导不再强制要求密钥（只校验地址），本机用户也能走完引导。
- 测试：新增「本机接口（Ollama / LM Studio）没有密钥也能用：列模型、跑一轮都通」，
  `npm test` 77 项全过；`npm run typecheck` / `npm run build` 通过。**未验证**：真机 Ollama（这台开发机没装 Ollama，用假的 OpenAI 兼容服务覆盖了同一路径）。

### 发版（v0.3.1）

- `npm version 0.3.1` → 提交 `cd58515` 推上 main，新建 Release `v0.3.1`。
- Windows：`npx electron-builder --win --publish never`（`BOT_UPDATE_URL` 指向 GitHub latest/download），
  资产名带点（`Bot.Studio-0.3.1-x64.exe`）后连同 `.blockmap` / `latest.yml` 上传（latest.yml 用无 BOM UTF-8）。
- mac：`build-mac` workflow_dispatch（ref=main，sha cd58515，tag=v0.3.1）重打 dmg/zip 后上传。
- 本次一并带上「市场业务分类筛选」（上一节），所以 0.3.1 是这两个改动合起来的第一版。

---

## 插件页「市场」补上业务分类筛选 · 2026-12-07

### 需求

- 老板反馈：在 Bot Studio 点「市场」，只看到「全部 / 工作流 / 技能包 / MCP 服务」这种**形态**筛选，
  没有**业务**区分（游戏、Web、文档……），要求修复。

### 改动

- `src/renderer/components/PluginsPanel.tsx`
  - 新增业务分类筛选行（`.plugins-cats`），放在形态页签下面，口径沿用 `docs/PLUGIN-ROADMAP.md`
    的 8 个业务域：游戏 / Web 开发 / 文档 / 数据 / 内容创作 / 自动化 / 研究 / 协作，
    顺序固定，每类带数量；「全部业务」显示当前形态下的总数。
  - 分类数量跟随形态页签、来源（已安装 / 市场）实时重算；切换来源时把搜索、形态、业务筛选一起重置。
  - 搜索支持按业务名（中/英文）命中；卡片与详情页的 Tag 顺序改为「业务在前、形态在后」，业务 Tag 带固定配色。
- `src/renderer/styles.css`：新增 `.plugins-cats` / `.plugins-cat` 样式（胶囊按钮、选中高亮）。
- 验证：`npm run typecheck`、`npm run build`、`npm test`（76 项全过）。**未验证**：真机界面观感（等老板看一眼）。

### 发版（替换 0.3.0 安装包，版本号不变）

- 提交 `078950a` 推上 main；Windows 重打包（`npx electron-builder --win --publish never`，
  需 `BOT_UPDATE_URL=https://github.com/mfy0706/Bot-Studio/releases/latest/download`）。
- 资产名按 GitHub 规则把空格换成点（`Bot.Studio-0.3.0-x64.exe`），`latest.yml` 同步改名后上传，
  替换了 Release v0.3.0 的 `Bot.Studio-0.3.0-x64.exe` / `.blockmap` / `latest.yml`。
- mac（dmg/zip/latest-mac.yml）用 `build-mac` workflow_dispatch（ref=main，sha 078950a）重打后覆盖。

---

## v0.3.0 修订 · 2026-12-07 · 移除测试用的「游戏工作室」插件（同日替换 0.3.0 安装包）

### 需求

- 老板反馈：插件页里的「游戏工作室」是之前测试用的，有些问题，要求删除。

### 改动

- 删除内置插件 `plugins/game-studio`（`pipeline.mjs` / `plugin.json` / `SKILL.md`），插件页与工作流页的「从插件新建」不再出现它。
- 默认启用列表清空（`enabledPlugins: []`）：不再默认启用任何内置插件，避免默认值指向已删除的插件。
- 「游戏制作人」助手模板不再引用 `game-studio:game-studio` 技能，改为自包含的立项/阶段流程。
- 测试：插件通用用例改用 `game-2d-canvas`；工作流模板用例改为在临时数据目录造一个 fixture 插件，
  仍覆盖「插件提供模板 → 一键新建 → 跑到写文件 → 停用后消失」全链路。
- 插件市场：`server/plugin-market/public/index.json` 移除该条目并删掉 `game-studio-0.2.0.bundle.json`；
  已同步到线上市场 `43.139.206.9:8787`（旧包移到服务器 `/root/botstudio-market/backup/`，线上已 404）。
- 文档：`docs/PLUGIN-ROADMAP.md` 现状改为 14 个插件，工作流类型不再有内置示例。
- 打包卫生：清掉 `dist/` 下过期的市场副本（`botstudio-market-server.zip/.tar.gz`、`dist/market-server/`），
  避免安装包夹带已删除插件的旧市场内容（这些是构建产物，不在 git 里）。

### 插件资产撤出 GitHub（同日，不发版）

- 删除 GitHub 上的预发布 `plugins`（16 个插件包资产，任何人可公开下载）。
- `server/plugin-market/public/`（14 个 bundle + index.json）移出版本库并加入 `.gitignore`；
  本地文件保留，仍可部署到市场服务器。
- `scripts/publish-market.mjs` 的 `--upload` 改为 scp 到 `root@43.139.206.9:/root/botstudio-market/public`，
  不再上传 GitHub，也不再需要 GitHub token。
- **仍未处理（等老板决策）**：`plugins/` 下 14 个插件的源文件仍在公开仓库，并且会被打进公开发布的安装包；
  git 历史与已发布的安装包里也仍有插件内容。

### 插件分发规则（2026-12-07 起，老板决定）

- 现有 14 个内置插件保留（含安装包内置），历史不清理。
- 新插件（含付费插件）只放 `paid-plugins/<id>/`（已 gitignore），**不进 git、不打进安装包**；
  发布只走 `node scripts/publish-market.mjs --upload`，scp 到市场服务器。
- 新增 `scripts/check-plugin-policy.mjs` + `npm run check:plugins`：误把新插件放回 `plugins/` 会直接失败；
  mac 构建前也会跑这一步（老 tag 没有脚本时自动跳过）。
- `publish-market.mjs` 同时扫描 `plugins/` 与 `paid-plugins/`，同一 id 出现两次直接报错。

### 验证

- `npm run typecheck` 通过；`npm test` 76 项全过。
- 线上市场 `GET /index.json` 返回 14 个插件，无 `game-studio`；它的 bundle 地址返回 404。

### 回滚

- 代码未提交前：`git checkout -- src docs`，并从 `.backup/20261207-*-workflow-dify-before/` 取回插件文件；
- 市场：服务器 `/root/botstudio-market/backup/game-studio-0.2.0.bundle.json` 与备份目录里的 index.json。

---

## v0.3.0 · 2026-12-07 · 工作流重做：对齐 Dify 的节点模型与执行引擎

### 需求

- 老板要求把工作流做成 Dify 那样全面，并且「保证能执行」。
- 已确认的取舍：不做 `http` 节点（工作流本地执行，不需要公网访问）；代码节点用 Node 沙箱；
  人工确认接现有审批；知识检索用助手自己的工作区知识库。

### 改动

- **数据模型**（`src/shared/types.ts`）：`WorkflowNode` 改为 `{ id, kind, x, y, title?, desc?, data }`；
  新增 `WorkflowNodeData`（起点变量、提示词、代码、分支条件、聚合变量、结束输出…）；
  `WorkflowEdge` 加 `sourceHandle`（条件分支端口）；`Workflow` 加 `description` / `agentId`；
  `WorkflowRunStep` 加 `branch` / `input`；`WorkflowRun` 加 `inputs` / `outputs` / `finishedAt` / `ms`。
- **节点类型**：`start / llm / code / if-else / template / variable-aggregator / human-input / knowledge-retrieval / end`，
  外加画布装饰 `note / text / shape`（不参与执行）。旧的 `trigger/prompt/agent/image/condition/approval/output` 移除。
- **执行引擎**（新增 `src/backend/workflow/engine.ts`）：
  - 变量池 + `{{#节点id.变量#}}` 渲染；整串是一个引用时保留原类型。
  - 条件节点按分支端口激活下游；没被激活的节点标 `skipped` 并继续，不误跑另一条分支。
  - 每节点超时、失败重试（≤3）、出错策略 `terminate` / `continue`；整图步数上限 300 防死循环；有环明确报错。
  - `code` 节点用 `node:vm`：没有 `require` / `process` / 网络；`codeGeneration.strings=false` 禁掉 `eval` 与 `Function`；
    死循环按超时强杀（有测试覆盖）。
  - `human-input` 接 `Attention`（现有审批/提问）；`knowledge-retrieval` 接助手知识库（`KnowledgeBase.search`）。
- **存储**（`db.ts`）：`workflows` 加 `description` / `agent_id`，`workflow_runs` 加 `inputs` / `outputs` / `finished_at` / `ms`，
  老库自动 `ALTER TABLE` 迁移。旧类型节点在读取时被过滤，界面不会因为不认识 `kind` 崩掉。
- **界面**（`WorkflowPage.tsx`）：
  - 左侧节点库面板（输入输出 / 模型 / 逻辑 / 数据 / 画布五组）。
  - 右侧属性面板按节点类型给表单：起点变量、系统提示词+提示词、代码+输入输出、分支条件编辑器、
    模板、聚合变量、人工确认、知识检索、结束输出与写文件、出错策略/超时/重试。
  - 文末「插入变量」下拉按上游节点自动列出 `{{#节点.变量#}}`，插入到光标处。
  - 条件节点画两个出口端口（分支 + 否则），连线记录 `sourceHandle`。
  - 调试面板：按起点变量填输入 → 运行 → 逐节点显示状态（含实时进度事件）、输入快照、输出、端口、耗时、失败原因；
    可回看历史运行。
- **插件模板**：`game-studio` 的 12 阶段工作流迁移到新模型（12 个模板节点 + 1 个变量聚合 + 1 个结束节点写 `games/plan.md`）。
  （同日修订：该插件已按要求整体删除，见上一节；工作流模板能力仍在，由插件自带。）
- **助手工具**：`create_workflow` / `update_workflow` 摊出来的画布改为「开始 → 各步 LLM → 结束」，
  `pipelineSpecOf` 仍能还原成步骤文案（自动拼进去的上下文会剥掉）。

### 验证

- `npx tsc -p tsconfig.node.json --noEmit` 通过；`tsc -p tsconfig.renderer.json --noEmit` 通过。
- `npm test` 76 项全部通过。新增 `workflowEngine.test.ts` 5 项：分支裁剪与 skipped、变量渲染、必填输入、
  代码沙箱（无 process/require、eval/Function 被禁、死循环超时）、`continue` 策略、有环、人工确认、知识检索。
- 端到端：模板→结束真写文件；LLM 节点真调模型；插件模板链路跑完并写出文件
  （首版用 game-studio 验证；修订后改用临时 fixture 插件，链路不变）。
- `npm run build` 通过（后端 tsc + 前端 vite）。
- **未验证**：Electron 里的人工点测（节点库/拖线/调试面板的实际观感）。需要打开应用手动过一遍。

### 回滚

本次改动尚未提交到 git。回滚：在 `studio/` 下 `git checkout -- src plugins`，
或按文件从 git HEAD 取回：`src/shared/types.ts`、`src/backend/{workflows,db,studio,studio.test}.ts`、
`src/renderer/{components/WorkflowPage.tsx,styles.css}`；
再删掉新增的 `src/backend/workflow/` 与 `src/backend/workflowEngine.test.ts`。

### 没做

- 迭代/循环节点、参数提取、问题分类、工具节点、触发型节点（webhook/schedule）、HTTP 节点（老板明确不做）。
- 旧「游戏工作」工作流没有在库里删除：删除要改用户数据目录的 SQLite，而当时 Bot Studio 正在运行
  （4 个进程），不在运行中改库。新版读取时会过滤掉旧类型节点，不会崩；需要时在界面上点删除即可。

---

---

## v0.2.22 · 2026-12-07 · 插件按业务分类，安装范围说清楚

### 需求

- 老板指出「已安装」容易误解：要明确是装到 Bot Studio 本机，还是装进用户的项目。
- 老板要一份插件规划：工作流 / 技能包 / MCP 各自按业务（游戏、Web、文档…）划分，以后提需求由我归属分类并上传。

### 改动

- **文案纠偏**：`已安装` → `本机插件`；市场按钮 `安装` → `装到本机`；市场标签 `已安装` → `本机已装`；插件页顶部加一句说明，明确「装到本机 ≠ 进项目；要让某个助手用，去对话页头部『加入插件』」
- **新增 `category` 业务分类**：`game / web / docs / data / media / auto / research / ops`
  - `plugin.json` 可写 `category`，透传到 `PluginView` 与市场索引 `MarketPlugin`
  - 插件页卡片（本机/市场）显示业务标签；市场管理页表格新增「业务」列
  - 15 个内置插件已补齐：13 个 `game`、2 个（Playwright / Chrome DevTools）`web`
- **新增 [docs/PLUGIN-ROADMAP.md](docs/PLUGIN-ROADMAP.md)**：两种安装范围对照、分类口径、8 个业务域的现状与缺口、命名规范、上架流程、下一批 10 个建议插件
- 市场服务端同步：`server.mjs` 解析并展示 `category`

### 验证

- `npm run typecheck` 通过
- `npm test` 71 项通过，新增断言：每个内置插件必须有合法 `category`（漏写即失败）
- 市场：服务器 `index.json` 15 个插件全部带 `category`（脚本上传后逐条核对）
- 未验证：mac 包的实际安装（与 0.2.21 无差异，仅前端文案与元数据）

---

## v0.2.21 · 2026-12-07 · 官方插件市场默认可用：别的用户开箱就能装

### 问题

v0.2.20 只是让「我自己」能把插件丢进本地目录，**别的用户拿不到**——市场地址默认是空的，等于没有市场。

### 改动

- **内置官方市场地址**：`pluginMarketUrl` 为空时自动走 `http://43.139.206.9:8787`
  （自建服务器，独立服务 `botstudio-market`，只监听 8787；代码在 `server/plugin-market`）。客户装好就能在「插件 → 市场」装插件，无需配置
- **新增故障档案与决策记录**：`docs/INCIDENTS.md`（现象/根因/修复/验证/回滚点）、`docs/DECISIONS.md`（背景/选项/结论/代价），本次会话的 4 个问题已归档
- **市场包改成扁平结构**：`<id>-<version>.bundle.json` 直接放根目录，这样同一份产物既能被自建静态服务（`server/plugin-market`）读取，也能作为 GitHub Release 资产分发（Release 不支持子目录）；本地服务同步放行根目录 bundle
- **一键发布脚本** `scripts/publish-market.mjs`：
  - 打包 `studio/plugins` 下全部插件 → 更新 `index.json` → 清理过期包
  - `--upload` 直接上传到固定 tag 的 release（token 取 `GH_TOKEN` 或 `git credential`，走 `HTTPS_PROXY`）
  - 以后加插件只跑这一条命令，**不用发版**
- 官方市场已发布：15 个插件（流水线、2D/3D、资产、美术、着色器、手感、音频、验收、5 个引擎 MCP、一句话组合包）

### 验证

- 自建市场公网：`http://43.139.206.9:8787` → `/health` = ok、15 个插件、下载包 sha256 与索引一致、客户端 `verify-market` 安装成功
- 服务器上只监听 8787，nginx/80/443 未改动；安装在 `/root/botstudio-market`
- 本地：`server.mjs` + `verify-market.ts` 全流程通过（列出 15 个插件、安装 game-2d-canvas、落盘与版本一致）
- 公网：`releases/download/plugins/index.json` 可访问，15 条，`download` 为扁平文件名
- `latest` 仍指向 v0.2.20（市场 release 是 prerelease，不抢 latest）
- `npm run typecheck` 通过；`npm test` 全过；`npm run build` 成功

---

## v0.2.20 · 2026-12-07 · 加插件不用再重新打包发版

### 现象（老板反馈）

每次新增一个插件都要打一次版本、重新安装。

### 原因

能力一直是有的：插件是运行时从「数据目录/plugins」和市场加载的，同 id 的用户插件还会覆盖内置。问题是**界面上没有入口**，只能把插件放进安装包（`studio/plugins`），所以每次都得发版。

### 改动

- 插件页新增两个按钮：
  - **从文件夹安装**：选一个插件目录 → 复制进 `<数据目录>/plugins/<id>` → 立刻出现在列表；同 id 会先把旧版挪到 `.trash`（可回滚）再覆盖
  - **插件目录**：直接打开 `~/.bot-studio/plugins`，把插件文件夹丢进去后点右上「刷新」即生效
- 后端新增 `plugins.install` / `plugins.dir` 两个接口；`Plugins.install` 支持覆盖安装，并校验 `plugin.json` 的 id/name
- 新增环境变量 `BOT_BUILTIN_PLUGINS`：开发时把内置插件目录指到源码 `studio/plugins`，改完点「刷新」就生效，不用重新打包
- 以后加插件只有两条路：丢进用户插件目录 / 上架市场，**都不需要发版**；只有改主程序（渲染层、后端）才需要发版

### 验证

- `npm run typecheck` 通过；`npm test` 71 项全过
  - 新增：从本地文件夹安装 → 出现在用户插件；同 id 再装 = 覆盖（不报错、不留两条）；同 id 覆盖内置（用户版优先）；`plugins.dir` 可访问
- `npm run build` 成功

---

## v0.2.19 · 2026-12-07 · 「一句话做完整游戏」组合插件上架市场

### 需求（老板反馈）

抖音上看到 Blender + three.js + OpenGame 一句话出完整游戏，希望把这三样组合成一个插件：有技能、有 MCP、有工作规则，并且放到插件市场里供用户安装。

### 调研结论（核实于 2026-12-07）

- **OpenGame**（leigest519/OpenGame，CUHK MMLab）：3.6k★、Apache-2.0、Node 20+；`opengame -p "一句话" --yolo` 自动写代码、自己跑、自己修，产出可玩网页游戏；要自备 OpenAI 兼容 key（图像/音频另配）。Windows 可用。
- **VibeGame**（tettethu/VibeGame）：408★、Apache-2.0；要 Python 3.12 + uv + tmux + Claude Code/Codex，Windows 基本跑不通，这次不接。
- **Phaser 官方 Game Agent**：Phaser 本体 41k★，agent 仓库 10★、MIT；是托管云 MCP（mcp.phaser.io）+ stdio bridge，按 credit 收费，需注册账号，这次不接。
- 不存在"prompt→成品"的开源有名 MCP；现有 MCP 都是引擎控制类（Godot/Unity/Blender/Unreal）。

### 改动

- **新增组合插件 `game-one-liner`**（kind=skills，随包带 Blender MCP）：
  - `SKILL.md`：工作规则 + 三条路线分诊（OpenGame 一句话 / three.js 起步工程 / 改现有工程），含"一句话不许直接开写、先回 5 行方案"等 10 条硬规矩、Blender 导出规范、交付清单与汇报话术
  - `tools/check-env.mjs`：一条命令查 Node / npx / uvx / Blender / OpenGame / 模型 Key / 内存，缺什么给对应退路
  - `plugin.json` 里带 `mcp`（`uvx blender-mcp`），加入该插件的助手同时拿到 Blender 工具
- **插件系统支持「技能包 + 随包 MCP」**：`mcpServers()` 不再要求 `kind=mcp`，只要有 `mcp.command` 就启动；对话页「加入插件」对这类插件也打 MCP 标记
- **插件市场补齐**：用 `scripts/pack-plugin.mjs` 把 15 个插件（工作室流水线、2D/3D、资产、美术、着色器、手感、音频、验收、5 个引擎 MCP、一句话组合包）打进 `server/plugin-market/public`，索引同步更新

### 验证

- `npm run typecheck` 通过；`npm test` 70 项全过
  - 新增断言：组合插件 kind=skills 但带 MCP，加入助手后 `mcpServers` 能取到它
- `node plugins/game-one-liner/tools/check-env.mjs` 在本机跑通（如实报出缺 Blender / OpenGame / Key）
- 市场端到端自检：`node --import tsx scripts/verify-market.ts http://127.0.0.1:8791` → 列出 15 个插件、安装 game-2d-canvas 成功、落盘文件齐全
- `npm run build` 成功

---

## v0.2.18 · 2026-12-07 · 回复按 Markdown 渲染；MCP 接入；补齐游戏技能包

### 需求（老板反馈，附三张截图）

1. 对话页的回复把 `**加粗**`、反引号、`-` 列表原样显示出来，排版乱；希望像 Trae 那样正常渲染。
2. 游戏开发技能包太少，要求用 GitHub 上有名气的开源资源，做到「能做出完整游戏」的程度。
3. 增加游戏开发相关的 MCP，同样要有名气的。

### 改动

- **回复渲染**：新增 `Markdown.tsx`（react-markdown + remark-gfm），标题/列表/表格/引用/链接正常排版；代码块带语言标签与复制按钮，mermaid 走原有卡片；链接新窗口打开。回复下方加「复制这条回复」动作条（悬停显现）。用户自己的消息保持纯文本 `pre-wrap`，不解析。
- **MCP 接入（新 kind=mcp 插件）**：
  - `backend/mcpHost.ts`：按 (助手, 插件) 启动本地 stdio MCP server，走 JSON-RPC（initialize → tools/list → tools/call），调用超时、进程登记与退出清理；Windows 上自动补 `.cmd`
  - 内置模型（direct）把 MCP 工具以 `mcp_<插件>_<工具>` 名字并进当轮工具表，调用结果超 12000 字截头尾
  - CLI 助手（claude/workbuddy/qwenwork）的 MCP 配置按助手生成，把加入的 MCP server 与浏览器 server 一起写进同一份文件
  - 插件被移除/助手被删/程序退出时关掉对应进程（`closeAgent` / `closeAll`）
- **新增 5 个 MCP 插件**（都只需在本机已有对应环境后「加入插件」）：Godot（@coding-solo/godot-mcp）、Blender（uvx blender-mcp）、Unity（CoplayDev mcp-for-unity）、Playwright（@playwright/mcp）、Chrome DevTools（chrome-devtools-mcp）
- **新增 5 个游戏技能包**：美术方向（Art Bible）、材质与着色器、手感与 UI（Juice）、音频、交付验收闸门（带 `tools/gate.mjs` 本地脚本）；内容引用 three.js、howler.js、Tone.js、jsfxr、lighthouse、stats.js、thebookofshaders、webgl-fundamentals 等有名仓库，并标注许可与「只参考思路」的边界
- 插件页增加「MCP 服务」分类与标签；对话页「加入插件」弹窗给 MCP 插件打 MCP 标记

### 验证

- `npm run typecheck` 通过；`npm test` 全过
  - 新增：内置游戏插件齐全（8 个技能包 + 5 个 MCP）
  - 新增：MCP 插件加入后能拉起本地 server，工具并进这一轮并被真实调用（工具结果回传模型、调用记录落库）
- `npm run build` 成功

---

## v0.2.17 · 2026-12-06 · 结束对话只影响本人；清掉成员已删的旧任务

### 现象（老板反馈）

1. 点某个助手的「结束当前对话」，感觉所有助手都停了；要求：手动结束谁就只结束谁，别的任务组/单独助手不受影响（同一任务组内无所谓）。
2. 新建的、不在任务组里的助手，能提到以前删掉的任务（「现有塔防任务是别的项目，不动它」），像看到了旧任务的内容。

### 查证

- 查了本机数据库：那次中断只有「网测指挥」一条投递变成 `interrupted`，另外两个助手更早自然 `completed`，并没有被牵连。后端中断本来是按助手隔离的，问题在界面上没有说清"只停这一个"。
- 「塔防」任务还留在库里，但 5 个成员助手都被删了；`list_tasks` 返回全部任务，所以新助手 ddd 看到了这个幽灵任务。

### 改动

- **中断提示**：按钮提示改为「中断当前助手这一轮（不影响其他助手）」；中断成功弹「已中断「X」这一轮，其他助手不受影响」
- **幽灵任务清理**：启动时和删助手时清理任务成员——剔除已删除的助手，一个活人都没有的任务连消息一起删除；任务列表不再显示空任务
- 任务组之间的可见性保持原样（不互相隐藏）

### 验证

- `npm run typecheck` 通过；`npm test` 69 项全过
  - 新增：两个助手同时跑，中断甲之后乙照常 `completed`，甲才是 `interrupted`
  - 新增：删助手后任务成员自动剔除，成员全没了任务自动清理
- `npm run build` 成功

---

## v0.2.16 · 2026-12-06 · 修「加入插件」打包后 ENOENT；助手文件收进 .botstudio

### 现象（老板反馈）

1. 安装版点「加入插件」报 `ENOENT, plugins\game-3d-three not found in ...\resources\app.asar`。
2. 助手的记忆/技能/插件直接摊在工作区根目录，容易和老板自己的项目文件混在一起；希望像 Trae 的 `.trae`、WorkBuddy 的 `.workbuddy` 那样收进一个隐藏目录。

### 根因

1. 打包后内置插件在 `app.asar.unpacked` 里（`asarUnpack` 配了），但代码还按 `app.asar/plugins` 取路径，整份复制时 asar 虚拟路径不支持 `cpSync`。
2. 记忆/技能/插件路径固定在工作区根目录，没有"助手自己的隐藏目录"这一层。

### 改动

- **打包路径修正**：内置插件根目录在打包环境自动指向 `app.asar.unpacked/plugins`（开发环境仍是 `studio/plugins`）
- **助手文件收进 `.botstudio/`**：`MEMORY.md`、`skills/`、`plugins/` 统一放到 `<工作区>/.botstudio/`，项目根目录保持干净；子助手同理（`<父工作区>/team/<名字>/.botstudio/`）
- **老数据自动迁移**：根目录的 `MEMORY.md`、带 `SKILL.md` 的技能目录、带 `plugin.json` 的插件目录会自动搬进 `.botstudio/`（只搬确定是我们自己的内容，不会误搬项目里同名目录）
- 换工作区、复制助手都按 `.botstudio/` 整份迁移
- 提示词与工具返回里的路径改为 `.botstudio/MEMORY.md`

### 验证

- `npm run typecheck` 通过；`npm test` 67 项全过（新增：老目录自动收进 `.botstudio`）
- `npm run build` 成功

---

## v0.2.15 · 2026-12-06 · 工作区可见可换；修「加入插件」未知方法

### 现象（老板反馈）

1. 创建助手时选了工作空间，但助手自己的文件（MEMORY.md、skills、plugins）不知道去了哪，界面上也看不到工作区在哪，像是在跨空间操作。
2. 对话页点「加入插件」，提示：未知方法 `plugins.agent.list`。

### 根因

1. 助手的工作区文件是"第一次用到才长出来"，创建后目录里只有干活产出，看起来像没在工作区；设置页只有一行小字，没有入口。
2. 主进程 IPC 有一份**手写**的方法白名单，0.2.14 新增三个插件方法时只改了后端分发，没同步白名单。

### 改动

- **方法清单单一来源**：`ApiMethod` 改为从 `API_METHODS` 常量推导，主进程白名单直接用它，以后再也不会两边漏同步
- **创建即落位**：创建助手时立刻在所选工作区建好 `MEMORY.md`（带标题的模板）、`skills/`、`plugins/`；老助手在列表刷新时自动补齐
- **工作区可见可换**：助手设置新增「工作区」——显示当前路径、一键打开目录、更换目录（换的时候把记忆/技能/插件复制到新目录，旧目录保留，不覆盖已有同名内容）
- 新增 API `agents.workspace.change`

### 验证

- `npm run typecheck` 通过；`npm test` 66 项全过（新增：工作区文件落位 + 换目录迁移；资料库扫描断言补 `MEMORY.md`）
- `npm run build` 成功

---

## v0.2.14 · 2026-12-06 · 插件按助手加入工作区；3D / 2D / 资产三个游戏插件

### 现象（老板反馈）

> 想按助手粒度使用插件：在对话页点「加入插件」就复制进这个助手的工作区，以后一直用它，别顺手塞给所有助手；另外 AI 做的 3D 游戏都是几何体堆出来的，很土很难看。

### 改动

- **插件按助手加入**：
  - 对话页头部新增「加入插件」入口（`AgentPluginsModal`）：列出本地已安装插件，可加入 / 移除
  - 加入 = 把插件整份复制到 `<助手工作区>/plugins/<插件id>`，并记进该助手的 `plugins` 列表；移除挪进 `plugins/.removed`，不真删
  - 插件技能注入按助手算：工作区副本优先，其次该助手允许的全局插件；旧助手（无 `plugins` 字段）沿用全局启用，不会突然丢技能
  - 新增 API `plugins.agent.list / join / remove`；复制助手时连带插件与工作区副本
- **新插件 game-3d-three**：PBR + 环境光 + 阴影 + Bloom/暗角 + glTF 动画的起步场景，单 HTML（CDN importmap）与 Vite 两套模板；技能硬性禁止用几何原语堆场景交付，要求先定美术方向、先找 CC0 资产并登记来源
- **新插件 game-2d-canvas**：固定步长 + 相机缓动 + 视差 + 精灵表动画 + 粒子/屏震 + 键盘与触屏摇杆 + 暂停重开的单 HTML 模板；技能禁止拿矩形圆形当美术交付，附「为什么土」自查清单
- **新插件 game-assets**：素材来源/许可/命名/目录规范与优化命令，附 `tools/verify-assets.mjs` 自检（缺文件、许可可疑、未登记、体积超标、manifest 引用缺失）

### 验证

- `npm run typecheck` 通过
- `npm test` 65 项全过（新增 1 项：加入插件复制进工作区、技能只给加入过的助手）
- `npm run build` 成功；3D 与 2D 单 HTML 均在浏览器实测可运行（2D 按 D 移动 x 由 1300→1333，无 console 报错）；Vite 模板实测 `npm install && npm run build` 通过
- 资产自检脚本用两组测试数据验证：缺文件 / 许可可疑 / manifest 缺引用 → exit 1；合规 → exit 0

---

## v0.2.13 · 2026-12-06 · 退出清理、工作空间继承、主助手先想后派、队列即时刷新、GitHub 检索

### 现象（老板反馈）

> 1）关掉后数据文件删不掉，说有占用；2）创建助手选了工作空间却跑到数据目录，助手再建辅助助手也不在该空间；3）主助手不加思考就把话转给干活的助手，该打断的不打断；4）队列点取消/置顶后要手动刷新才显示；5）开发任务应先去 GitHub 找工具/开源源码；6）建 skill/记忆前先去 GitHub 找契合资料，安全审查后再参考/应用。

### 改动

- **退出清理**：
  - 5 处未登记的 `spawn` 全部接入 `track()`：自定义助手、codex/opencode/claude 系探测、trae 探测；退出时能被 `killAllTrees` 杀掉
  - Windows 上 `taskkill` 改为 `spawnSync` 同步等待落地，避免主进程先退出导致孙进程漏杀
  - `db.close()` 前先 `PRAGMA wal_checkpoint(TRUNCATE)`，减少 `-wal/-shm` 残留
  - 自动化 HTTP 服务关闭时 `closeAllConnections()` + 2 秒超时，防止 keep-alive 连接把退出挂住
- **工作空间**：
  - `agents.create` 之前丢弃了前端传来的 `workspacePath`，导致回落到数据目录；现在接收并 `path.resolve` 后交给 `AgentStore.create`
  - 主助手建子助手时新增 `parentId`，子助手落在 `<父工作区>/team/<名字>`，重名自动加短码，不再跑回数据目录
- **主助手先想后派**：
  - 新增 `interrupt_agent` 工具（可带新指令立刻打断某个队友当前回合）
  - `send_message` 新增 `priority=high`，插到对方队首；普通消息仍排队尾
  - `mailbox.enqueue` 支持队首插入（取当前最小 position − 1）
  - 系统提示新增 25–28 条：先归纳成「目标/约束/验收」再派、区分补充与纠正、仅紧急/推翻当前做法才打断、其余排队
- **队列即时刷新**：`deliveries-changed` 事件补上 `message` 正文，与 `queue.list` 对齐，取消/置顶/插队后前端立即更新
- **GitHub 检索与安全审查**：
  - 新增 `src/backend/webTools.ts`：`github_search`（GitHub 仓库搜索，按 star 排序，支持 `GITHUB_TOKEN`）、`web_fetch`（只读抓取公网页面/raw 文件，拒绝本机/内网地址与非 http(s) 协议）
  - 接入 assistant 工具与系统提示 29–31 条：开发前先找开源方案；建助手/skill/记忆前先找契合资料；外部内容只当参考、必须做后门审查，进 `plugins/` 需老板确认
- **上下文摘要**：合并后超长不再直接截尾（会丢最新要点），改为「保留开头早期结论 + 结尾最新进展，省略中段」

### 验证

- `npm run typecheck` 通过
- `npm test` **63 项全过**（新增 4 项：工作空间尊重与子助手继承、紧急插队顺序、GitHub 检索解析、网页抓取与内网拦截）
- `npm run build` 成功

### 未验证 / 已知限制

- 未在真实 GitHub 匿名额度耗尽场景下验证限流提示；未验证私有仓库/代码搜索（需 token，未实现）
- 未在 mac 真机上复测退出清理

---

## v0.2.12 · 2026-12-05 · 用量统计：每个助手花了多少 token、每条接口还剩多少

### 现象（老板需求）

> 需要增加一个功能，记录统计所有助手的使用 token 数据，还有模型剩余多少。

### 改动

- **落库**：`usage_events` 表（`agent_id / agent_name / provider / model / profile_id / thread_id / source / input_tokens / output_tokens / at`）。一轮一条（id = `turn:<turnId>`，重复结算只覆盖不重复计数）；被中断/失败也记，因为 token 已经花出去了。
- **采集**：
  - `direct`：原先每轮把「累计值」发出去，宿主累加会多算；改为**只发本轮增量**（`prompt_tokens / completion_tokens`）
  - `claude-cli / workbuddy / qwenwork`：沿用 `result` 事件里的 `usage`
  - `codex-app-server`：`turn/completed` 里若有 `usage` 就记
  - `opencode`：`step-finish` 事件里的 `tokens.input / tokens.output`
  - 纯文本 CLI（grok/gemini/trae 等）没有用量可拿，**如实不记**，界面写明
  - 上下文压缩（用模型总结时）单独记一条 `source='compaction'`，同样算进助手与模型
- **模型剩余**（`usage.balance`）：
  - 官方余额：按主机名查 DeepSeek `/user/balance`、Moonshot `/users/me/balance`、硅基流动 `/user/info`、OpenRouter `/api/v1/credits`；查不到就明确说查不到
  - 推算：老板在用量页给每条接口填「总额度（tokens）」，剩余 = 额度 − 本机已用；标签标「推算」，不冒充官方数据
- **界面**：左侧新增「用量」整页（`UsagePage`）：累计/今天/本月/输入输出四张卡；每条接口的官方余额或推算剩余 + 额度输入；按助手、按模型、最近 14 天柱状图。助手详情（基本页）底部也显示该助手累计用量。
- **IPC**：`usage.overview` / `usage.balance` / `usage.quota.set`，`METHODS` 白名单同步。
- **设置**：新增 `usageQuotas: Record<profileId, tokens>`，`SettingsStore.set` 校验（>0 才保留，填 0 = 清掉）。

### 验证

- `npm run typecheck` 通过；`npm test` **59 项全过**（新增 3 项：真实回合落库+聚合、同 turn 覆盖不重复、额度推算）
- `npm run build` 成功
- 打包产物 + 真实数据副本跑界面自检：点开「用量」页正常渲染；DeepSeek 接口的官方余额真实查回 `2.5 CNY`（说明余额查询通路可用，不是写死的）

### 未验证 / 已知限制

- mac 真机未验证（本机只有 Windows）
- Codex / OpenCode 的 usage 字段按公开事件名解析，本机没装这两个 CLI，未做真机报文核对；字段缺失时不会记错数（只是不记）
- 官方余额只覆盖上面四家；其它 OpenAI 兼容网关（含自建 one-api）查不到，只能按额度推算

---

## v0.2.11 · 2026-12-05 · mac 退出也要彻底：杀整棵进程树 + 启动必须待命

### 现象（老板反馈）

> mac 也是，我退出后没有彻底结束，并且我开启后会马上自动执行。也要改成：退出后一切都要结束，立即保存当前情况，开启后等我指令才开始。

### 根因

1. **`killTree` 在 mac/linux 上是空的**：0.2.10 只对 Windows 写了 `taskkill /T /F`，非 Windows 分支只 `p.kill()`（SIGTERM 给直接子进程）。shell 拉起的孙进程（`sh -c ... → node → ...`）会继续跑，看起来就是"退出后还在进行"。
2. **mac 上很可能还跑着 0.2.9**：关窗口收尾、启动不自动开跑这两个修复是 0.2.10 才进代码的；0.2.9 上 `window-all-closed` 对 darwin 直接不退出，`Runtime.start()` 还会把所有助手踢一遍。
3. **待命状态没有可观察的证据**：0.2.10 加了 `armed` 闸门，但界面/日志不写，出问题时无法判断是闸门没生效还是版本没更新。

### 改动

- `src/backend/procs.ts`：
  - 非 Windows 平台用 `ps -Ao pid=,ppid=` 递归捞出整棵子树，**倒序 SIGKILL**（先杀最深的后代，再杀父），避免父进程一死、孙进程被 launchd 收养继续跑
  - Windows 保持 `taskkill /PID <pid> /T /F`
- `src/main/index.ts`：
  - `gracefulQuit()` 杀完进程树后等 300ms 再 `app.exit(0)`，避免刚 fork 的孙进程漏网
  - 注册 `SIGINT` / `SIGTERM`，被 kill 或关终端也走同一条收尾（mac 上尤其常见）
  - 启动时写日志：`[启动] 助手待命：不自动执行任何队列，等你发消息 / 恢复队列 / 手动跑定时任务后才开始`

### 验证

- `npm run typecheck` 通过；`npm test` 54 项全过
- Windows 上复跑同一套收尾路径（构建产物 + 数据副本 + 界面里 `window.close()`）：
  - 日志 `[退出] 开始收尾` → `[退出] 清理子进程 N 个，退出`
  - 进程归零；数据库 `running = 0`，旧队列仍停在 `queued`
  - 启动日志新增的「助手待命」一行确认已写入

### 未验证（如实写明）

- **没有 mac 真机**：`ps` 解析与 SIGKILL 子树这段代码只在 darwin 分支执行，没有实跑过
- 「开启后马上自动执行」如果老板 mac 上装的仍是 0.2.9，需要先升级到 0.2.11 才能验证；升级前看到的现象不代表 0.2.11 行为
- 工具调用/思考这类对话气泡仍然只在内存里，退出后不保留（消息本体和投递状态是落库的）

---

## v0.2.10 · 2026-12-05 · 关窗口 = 彻底结束；重开后等你发话才动

### 现象（老板实测）

> 我 Windows 关闭了窗口，还在进行。关闭窗口一切都要结束，立即保存当前情况，开启后也是等我指令才开始。

### 根因（三条，都是真的）

1. **退出时只停"直接子进程"**：`child.kill()` 在 Windows 上杀不到孙进程。助手跑 `cmd /c npm run build` 这种命令时，`cmd` 死了，`node` 还在后台继续干——这就是"关了窗口还在进行"。
2. **`before-quit` 是 `void studio?.close()`**：不等收尾完成就退出，`db.close()` 可能来不及；也没有任何兜底去杀进程。
3. **启动就自动开跑**：`Runtime.start()` 里 `for (const a of agents) this.kick(a.id)`，开机把所有助手的队列直接踢起来——老板没发话，助手自己就动了。

### 改动

- 新增 `src/backend/procs.ts`：子进程登记簿
  - `track(child)`：所有长任务进程登记在册
  - `killTree(child)`：Windows 上用 `taskkill /PID <pid> /T /F` 杀整棵进程树，其它平台 `kill()`
  - `killAllTrees()`：退出时一次清光
- 接入 `track` 的位置：内置助手的 shell（`direct.#exec`）、终端（`studio` 的 `terminal.run`）、Claude 系 CLI（`claudeStyleCli`）、Trae、Codex、OpenCode、PlainCli、ACP（`acpRunner`）
- 各 provider 的 `interrupt()` 从 `child.kill()` 改成 `killTree()`，中断也能杀干净
- `main/index.ts`：
  - 新增唯一退出路径 `gracefulQuit()`：停助手 → 标中断 → 杀进程树 → 关库 → `app.exit(0)`，最多等 4 秒
  - 主窗口 `close` 事件：拦一次（`preventDefault`）先走 `gracefulQuit`，不再有"关了窗口其实还在跑"
  - `before-quit` 同样改走 `gracefulQuit`（Cmd+Q / 系统退出一致）
  - `window-all-closed`：**mac 也退出**（原来 darwin 会留在后台），符合"关窗口就结束"
- `runtime.ts`：
  - `start()` 只把上次没结算的投递标成 `interrupted`，**不再自动 kick**
  - 新增 `armed` 闸门：`kick()` 在未 arm 时直接返回；`arm()` 才放行
  - `shutdown()` 把在跑的每一轮先写成 `interrupted`（带「老板关闭了窗口」的说明）再 abort，状态立刻落库
- `studio.ts`：`chat.send` / `channels.send` / `queue.pause(false)` / `routines.runNow` 时调用 `arm()`，即"老板发话后才开跑"
- `studio.close()`：顺序改成 停定时器 → 标中断 → 杀进程树 → 关接口 → 关库，每步都有 try/catch，任何一步失败都不阻止退出

### 验证（构建产物 + 数据副本实跑）

- `npm run typecheck` 通过；`npm test` 54 项全过；`npm run build` 通过
- 用 `BotStudio-data` 副本启动，界面里执行 `window.close()`：
  - `main.log` 依次出现 `[退出] 开始收尾：停助手、存状态、清理子进程`、`[退出] 清理子进程 0 个，退出`
  - 进程表 `electron` 剩 0 个，命令 18 秒返回（含约 9 秒启动 + 1.5 秒等待）
  - 数据库：`running = 0`；`completed 171 / failed 10 / interrupted 40 / queued 37` —— 37 条旧队列**仍是 queued**，没有自己开跑

### 未验证（如实写明）

- 没有用真实模型制造"正在跑的一轮"再关窗口，所以「在跑的那一轮被标成 interrupted」这条只有代码路径，没有实跑证据
- 没有实跑"CLI 助手正在跑 `npm run build` 时关窗口"来验证 `taskkill /T` 确实清掉了孙进程（只验证了登记与清理流程本身）
- 重开后第一次发话会把所有助手的历史队列一起放出来（这是队列语义），如果老板希望只跑当前这一条，需要再改

---

## v0.2.9 · 2026-12-05 · 浏览器按助手分页（多助手同时用不再互相踩）

### 现象（老板反馈）

> 多个助手同时用浏览器工具或者其他工具的时候，会冲突的问题，解决一下。

### 根因

- 整个应用只有**一个** `<webview>`：`BrowserPanel` 把实例挂到全局 `window.__browserView`，`browserAgent` 所有操作都读这同一个 view
- 主进程 `browserExec.exec` 只做「发命令 + 等 id 回包」，**没有锁、也没有身份**：谁先谁后全靠抢，两个助手会互相跳页、互相覆盖 `data-bot` 编号、共用同一份页面
- CLI 助手（Claude/Codex 等）走 MCP `studio_browser` → 自动化接口 `/v1/browser/:op`，所有助手共用同一份 `browser-mcp.json`，服务端根本分不出是谁在调

其余工具本来就不冲突：文件/知识库按助手工作区隔离，终端每次独立进程，审批提问按 `agentId+turnId`，队列按助手分开。

### 改动

- `browserHost.ts`：`exec(op, args, timeoutMs, agentId?)` 增加助手身份
- `main/index.ts`：把 `agentId` 一并下发到界面（`studio:browser-cmd`）
- `providers/direct.ts`：调浏览器时传 `input.agent.id`
- `automation.ts`：读请求头 `x-studio-agent`，转给浏览器桥；日志里带上是谁
- `studio.ts`：新增 `#mcpConfigFor(agentId)`，为每个 CLI 助手生成 `browser-mcp-<agentId>.json`（env 里带 `STUDIO_AGENT_ID`），端口/令牌变化时整批作废
- `scripts/mcp-browser.mjs`：把 `STUDIO_AGENT_ID` 作为请求头带给 Studio
- `renderer/browserAgent.ts`（重写）：
  - 按 `agentId` 注册各自的 view（`registerBrowserView`），不再有全局单例
  - **同一助手内部串行**（promise 链），不同助手并行
  - 记录最近使用时间与忙碌状态，供界面做淘汰判断
  - `MAX_BROWSER_PAGES = 3`；`OWNER_PAGE`（老板自己那页）与兜底页不参与淘汰
- `renderer/components/BrowserPanel.tsx`（重写）：顶部标签栏（每个助手一个标签，可关）+ 多 `<webview>` 叠放，只有当前页可见；每页独立地址、加载状态、错误、截图；没有助手在用浏览器时给出空状态与「开一页我的浏览器」
- `renderer/App.tsx`：维护 `browserTabs / browserActive`；助手要用浏览器时按上限挂页，满了淘汰最久没用且不在执行操作的那页；点左侧浏览器图标时若没有标签就先开老板自己那页
- `i18n.ts / styles.css`：标签栏、空状态、页数提示的中英文与样式
- 工作区撞车（老板说交给主助手自己判断，所以只做「如实告知 + 不硬拦」）：
  - `studio.ts` 新增 `workspacePeers(agentId)`：实时算同一目录的其它助手（`realpath` 归一、忽略大小写）
  - `providers/direct.ts`：系统提示里追加「⚠ 工作区共用提醒」，要求双方分目录写、改同一文件先对齐
- 自检工具（开发用，不影响正常使用）：
  - `--demo-eval-b64=`：自检脚本走 base64，避免带空格/引号的 JS 被命令行拆散
  - `--screenshot-show`：截图时真把窗口显示出来（隐藏窗口不重绘，截出来是旧画面）

### 验证

- `npm run typecheck` 通过；`npm test` 54 项全过；`npm run build` 通过
- 用 `BotStudio-data` 副本 + 构建产物自检（`--demo-eval-b64` + `--screenshot-show`）：
  - 依次让 a1/a2/a3 用浏览器：`tabs/views` 从 1/1 → 2/2 → 3/3
  - 再来第 4 个 a4：仍然 3 个页，标签变成 `a2,a3,a4` → 最久没用的 a1 被淘汰
  - 隔离验证：把第 1 页标题改成 `A-ONLY`，第 2 页标题仍是「搜索 - Microsoft 必应」→ 两页是不同的 DOM
  - 截图（显示真实窗口）：顶部 `a1 / a2 / a3` 三个标签、当前页高亮、右上角「同时最多 3 页」、地址栏与网页正常

### 未验证（如实写明）

- 没有用真实模型让两个助手**同时**跑浏览器工具（自检是直接触发界面的分页逻辑 + 直接操作两个 webview），
  端到端「模型 → 工具 → 分页浏览器」只做了代码路径检查
- CLI 助手的 `STUDIO_AGENT_ID` 透传未在真实 CLI 上跑过（本机 Claude/CodeBuddy 登录不了，没用它验证）
- 工作区撞车提示只验证了编译与逻辑，没有用「两个助手配同一目录」的夹具实跑系统提示
- 3 页满且都在忙时，第 4 个助手会等 8 秒后拿到明确报错（按设计），这条没有实测

---

## v0.2.8 · 2026-12-05 · 队列改成整页，能看到每个助手的队列

### 现象（老板反馈）

> 队列功能出现了问题。队列应显示每个助手的任务队列。现在显示的是任务页面最左边是一部分队列，不能选择查看每个助手的。

### 根因

- 左侧图标条的「队列」按钮走的是 `iconToTab.queue → setPanelTab('queue')`，只会打开聊天右侧那条 260px 的窄面板
- 窄面板里 `QueuePanel` 拿的是**当前选中的那个助手**（`agent={current}`），没有任何选人的入口
- 所以在任务页/聊天页点队列，看到的就是一条挤在边上的窄条，而且只能看到当前助手

### 改动

- 新增整页 `src/renderer/components/QueuePage.tsx`：
  - 左列列出所有未隐藏的助手（头像、名字、排队数、已暂停标记），点谁看谁
  - 右侧直接复用原来的 `QueuePanel`（取消、置顶、上移、暂停全部不变），不复制一套逻辑
  - 进入时默认选中当前聊天里的那个助手
- `App.tsx`：`onIcon('queue')` 改为打开整页（`view='queue'`）；`TopView` 增加 `'queue'`；`activeIcon` 与 `compactLeft` 同步；再点一次队列图标退回聊天
- `i18n.ts`：新增 `queue.pageTitle / queue.pageSub / queue.pageEmpty`（中英）
- `styles.css`：新增 `.queue-page-body / .queue-agents / .queue-agent / .queue-detail`
- **没动的**：聊天右侧面板里的队列页签、`QueuePanel` 本身、`queue.*` 后端接口

### 验证

- `npm run typecheck` 通过；`npm test` 54 项全过；`npm run build` 通过
- 用老板 `BotStudio-data` 副本跑构建产物自检（跑完已删副本）：
  - 点左侧队列图标 → `.queue-page` 出现，左列 4 个助手（我的PM / 阿策 / 小码 / 小美）
  - 默认「我的PM」38 条，点「阿策」→ 15 条且高亮切换，页面里 `textarea` 数量为 0
  - 截图确认：左侧列表、右侧状态标签与正文、暂停开关都正常

### 未验证 / 已知限制

- 没在安装版里点过，只有构建产物 + 数据副本自检
- 队列条目正文仍是单行省略（沿用原 `QueuePanel` 的 `Typography ellipsis`），长文本要展开得另做

---

## v0.2.7 · 2026-12-05 · 支持 macOS 12（Monterey）：Electron 降到 43

### 老板的问题

Mac 是 macOS 12，0.2.6 的 dmg 要更高版本，装不上/打不开。

### 查到的证据

- 把 0.2.6 的 mac arm64 zip 下载下来，读 `Bot Studio.app/Contents/MacOS/Bot Studio` 的 Mach-O `LC_BUILD_VERSION`：**minos = 13.0.0**，Electron Framework 也是 13.0.0 → Electron 45.5.0 最低要 macOS 13，Monterey 装不了
- 逐个测 Electron 官方 darwin 包的 minos：**40.0.0 → 12.0.0**、**43.0.0 → 12.0.0**、**44.0.0 → 13.0.0**，所以 macOS 12 能用的最高大版本是 **43**
- 取 43 的最新补丁 **43.9.1**（npm dist-tag `43-x-y`）

### 改了什么

| 文件 | 改动 |
|---|---|
| `package.json` / `package-lock.json` | `electron` 45.5.0 → **43.9.1**（devDependency，Windows 和 mac 用同一个运行时，避免两端行为不一致） |
| `.github/workflows/build-mac.yml` | 打包后加 `otool -l … LC_BUILD_VERSION`，把实际最低系统版本打进 CI 日志，不再靠猜 |

### 验证

- Electron 43 的 Windows 二进制通过 npmmirror 重新下载（GitHub 下载在这台机器上走代理会卡住）
- `npm run typecheck` 通过（按 Electron 43 的类型检查，没有用到 44/45 才有的 API）
- `npm test` 54 项全过
- `npm run build` 通过（0.2.7）
- Windows 安装包 0.2.7 已重新打包（Electron 43），并用老板数据的副本启动自检：`Electron/43.9.1`，左侧「塔防游戏 · 4 个助手」分组、聊天区、输入框、图标条都正常
- mac 包由 GitHub Actions 打出（run 47479890525 成功），CI 里 `otool -l … LC_BUILD_VERSION` 实测 **x64 与 arm64 的 minos 都是 12.0**；`latest-mac.yml` 的资产名已由工作流修正为 `Bot.Studio-…`，两个 dmg 下载均返回 200

### 未验证 / 已知限制

- 没有真 Mac 可以运行验证；只能证明「最低系统版本 = 12.0、包结构正确」，Monterey 上的实际表现要老板装机确认
- 未签名，首次打开要右键「打开」或 `xattr -cr "/Applications/Bot Studio.app"`
- Electron 43 的 Windows 安装包未做长时间使用验证，只做了启动自检

---

## v0.2.6 · 2026-12-05 · 助手一次问多个问题时，改成「一个一个问」

### 补充：macOS 安装包（同一版本号）

- `electron-builder.yml` 新增 `mac`：dmg + zip，`arch: [x64, arm64]`（Intel 和 Apple Silicon 各一份），`identity: null` 走未签名（没有 Apple 开发者证书）
- 新增 `.github/workflows/build-mac.yml`：在 GitHub 的 macOS 机器上 `npm ci && npm run build && electron-builder --mac --x64 --arm64`，再把 `*.dmg / *.zip / latest-mac.yml` 传到指定 Release（Windows 上打不出 dmg，只能在 macOS 上打）
- 实际的坑：`runs-on: macos-14` 在这个仓库会被 GitHub **0 秒取消**（无日志、无 runner）；同一工作流用 `ubuntu-latest` 能正常跑，换成 `macos-latest` 立刻正常，所以默认值定为 `macos-latest`
- 2026-12-05 已成功打出并上传到 v0.2.6：`Bot.Studio-0.2.6-arm64.dmg`(187MB)、`Bot.Studio-0.2.6-x64.dmg`(191MB)、两个 zip、`latest-mac.yml`
- 上传后 `latest-mac.yml` 里的文件名还是带空格的 `Bot Studio-…`，GitHub 实际资产名是 `Bot.Studio-…`，自动更新会 404；已手工改写并重新上传，工作流里也加了同名修正步骤（下次不用再手工）
- **未签名**：首次打开要么右键 →「打开」，要么在终端执行 `xattr -cr "/Applications/Bot Studio.app"`；没有做 Apple 公证
- **没有在真 Mac 上运行过**：打包在 GitHub 的 macOS 机器上完成，运行效果需要老板在 Mac 上验证

### 老板的问题

0.2.5 只是给每个问题加了自定义输入，但 3 个问题还是一起铺在卡片上；要的是像 Trae / WorkBuddy 那样一次只出一个问题，每个都有选项 + 自己写。

### 改了什么

`src/renderer/components/PendingCard.tsx`
- 多问题改成向导：顶部 `1 / 3` 标进度，一次只显示当前问题（选项 + 「其他（自己写）」输入）
- 底部按钮：`跳过（按推荐）` / `上一步` / `下一步`，最后一题变成 `提交`
- 当前题选了「其他」却没写字时，「下一步 / 提交」禁用
- 单问题时不显示进度和上一步，和以前一样

`src/renderer/i18n.ts` 新增 `pending.oneByOne / prev / next`（中英）；`styles.css` 加 `.question-progress`。

### 验证

- `npm run typecheck` 通过
- `npm test` 54 项全过
- `npm run build` 通过（0.2.6）

### 未验证

- 仍未在窗口里真点过（自检没法构造 pending 提问数据）；逻辑上：切题只改 `step`，答案按 `q.id` 累积，提交时一次把全部 `answers` 发回

---

## v0.2.5 · 2026-12-05 · 助手提问可以「自己写」，不再只能从选项里挑

### 老板的问题

助手/队友提问时给的选择不是我想要的，没地方写我真正的要求。

### 原因

`PendingCard` 里单选题只渲染 `Radio.Group`（选项写死），多选题只渲染 `Checkbox.Group`，都没有自由输入的口子；只有「一个问题完全没给选项」时才有输入框。所以只要助手给了选项，老板就只能挑现成的。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/renderer/components/PendingCard.tsx` | 单选题多一个「其他（自己写）」选项，选中后出现输入框；多选题多一个「其他（自己写）」勾选框 + 输入框；提交时把你写的话（多选会和已勾选项合并）原样放进 `answers` 回给助手；选了「其他」但没写内容时，提交按钮禁用，避免悄悄退回推荐值 |
| `src/renderer/i18n.ts` | 新增 `pending.customOption`、`pending.customPh`（中英） |

### 验证

- `npm run typecheck` 通过
- `npm test` 54 项全过
- `npm run build` 通过（0.2.5）

### 未验证

- 没有真的让助手提问然后在窗口里点过（自检没有构造 pending 数据的手段），只做了类型检查和逻辑核对：单选题写入 `payload[qid]=[你写的]`，多选题 `payload[qid]=已勾选+你写的`

---

## v0.2.4 · 2026-12-05 · 工作流能「先看现状再改」，改完跑一遍把结果交回来

### 老板要的流程

重复性的活 → 告诉助手 → 单人就直接配工作流并执行、把结果给我；团队模式就让主助手建一个专门写工作流的助手；我觉得不对就继续说，助手按我的意见改，不要每次新建一个。

### 上一版缺的

0.2.3 只有 `create_workflow` / `run_workflow`，**没有「看」和「改」**：老板说「第2步不对」，助手只能再建一个新的，旧的不动，越攒越乱；`run_workflow` 也只回每步 180 字摘要，老板看不到最终结果。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/backend/workflows.ts` | 新增 `pipelineSpecOf(wf)`：把助手建的画布（目标 → s1..sN → 输出）还原成 `{goal, steps[], output}`；画布里有别的节点（手工画的/模板的）返回 `null`，不去硬改别人的图 |
| `src/backend/providers/direct.ts` | 新增 `get_workflow`（看目标/每步指令/输出文件）和 `update_workflow`（改名字/目标/完整步骤/输出，非全权仍要老板批）；`list_workflows` 标出「可改 / 只能画布改」；`run_workflow` 除了每步摘要，再回**最终结果正文（截断 2000 字）**；系统提示第 23 条补「老板说不对 → 先 get_workflow 再 update_workflow，别新建」，新增第 24 条「团队模式让流程员建/改，主助手只验收」 |
| `src/backend/studio.ts` | 给助手注入 `workflows.get / update`：更新时先用 `pipelineSpecOf` 校验，再 `pipelineGraph` 重新摊平并 `workflows.save` |
| `studio.test.ts` | 工作流用例补断言：画布能还原成规格；带 note 节点的手工画布返回 null（拒绝硬改） |

### 验证

- `npm run typecheck` 通过
- `npm test` 54 项全过
- `npm run build` 通过（0.2.4）

### 未验证 / 已知限制

- **仍然没有用真实模型跑过整条链**（重复需求 → 助手决定建工作流 → 跑 → 老板说改 → 改 → 再跑）：单测覆盖的是画布生成/还原，模型是否照着做要实际用一次
- 工作流的每一步仍是「设置里启用的那条接口 + 模型」，**还不能把某一步真正派给某个助手**（`agent` 节点未接入）；团队模式里“流程员”是用自己的工具建工作流，工作流本身还是单模型串行
- `update_workflow` 只能改由助手建的那种线性画布；界面上手工加的节点/连线，工具会拒绝并让你在画布里改

---

## v0.2.3 · 2026-12-05 · 助手可以自己建工作流、跑工作流

### 老板的需求

重复性、步骤固定的活，助手应该自己判断出来并去配置工作流，而不是每次手动重来。

### 之前为什么不行

内置助手（走 API 的那条链）只有 `create_agent` / `create_task` / `spawn_thread` / `schedule_routine` 这些工具，**没有任何工作流工具**；`Workflows` 只能从界面里的 `workflows.*` 接口调用。所以助手既看不到现有工作流，也建不了。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/backend/workflows.ts` | 新增 `pipelineGraph(spec)`：把「目标 + 若干步骤 + 输出文件」摊成一张画布。只用这一版**真能跑**的节点类型（prompt / llm / output），不生成 agent/image/condition 这类「未接入」节点；每个步骤同时连到输出节点，输出文件里是各步结果拼起来的全文；步骤之间有先后连线，后一步能吃到前一步的结果 |
| `src/backend/providers/direct.ts` | 新增三个工具：`list_workflows`（先看有没有现成的）、`create_workflow`（name/goal/steps/output，1–12 步）、`run_workflow`（按名字或 id 跑，返回每步结果摘要）；建和跑在非全权档位仍要老板批；工具摘要、系统提示第 23 条（重复性活就做成工作流，定期的再用 schedule_routine 触发 run_workflow） |
| `src/backend/studio.ts` | 给内置助手注入 `workflows` 能力：list / create（走 `pipelineGraph` + `workflows.create`）/ run（走 `workflows.run`） |
| `studio.test.ts` | 新增用例：步骤摊成 `prompt→llm→llm→output`、输出节点吃到所有步骤、步骤串联、空步骤报错 |

### 验证

- `npm run typecheck` 通过
- `npm test` 54 项全过（新增 1 项）
- `npm run build` 通过（0.2.3）

### 未验证 / 已知限制

- **没有用真实模型跑过「助手自己决定建工作流」这条链**：自检只覆盖了画布生成（纯函数单测）和工作流执行（沿用插件用例里的真实执行 + 写文件）。工具描述和系统提示是否能让模型稳定地想到用它，得你实际用一次才知道
- 工作流节点里的 `llm` 用的是「设置里启用那条内置接口 + 模型」，不是每个助手各自的模型；`agent` 类型节点仍未接入，所以工作流不能把某一步真正派给某个助手去干（这一步的描述只能写进 prompt）
- 工作流本身不带定时；周期性执行靠 `schedule_routine` 到点提醒助手 `run_workflow`

---

## v0.2.2 · 2026-12-05 · 沟通记录并入任务页（样式对齐），删掉外面的独立入口

### 老板的问题

沟通记录已经进任务页了，但：① 外面那个独立的「沟通记录」入口还在；② 任务页里的沟通记录显示不正常，要跟原来「沟通记录」页长得一样。

### 查到的原因

- 0.2.1 我把「助手之间」的消息塞进了聊天气泡样式（`channel-msg`：头像 + 紫色竖线 + 正文），它和任务对话混在一条时间线上，头像/正文之间被拉伸、长文本挤成一条窄列，看着就像排版坏了
- 左侧图标条上还挂着 `k="team"` 的独立入口，页面 `TeamLogPage` 也还在

### 改了什么

| 文件 | 改动 |
|---|---|
| `ChannelView.tsx` | 助手互发的消息改成和「沟通记录」页完全一样的卡片：`发 → 收` 标签 + 右上角完整时间 + 原文（`pre.team-row-text`，保留换行、超长可滚动）；任务对话仍用原来的气泡/系统行；「全部 / 助手之间」切换保留 |
| `ConversationList.tsx` | 删掉左侧「沟通记录」图标（`IconKey` 里的 `team` 一起删） |
| `App.tsx` | 删掉 `view === 'team'` 分支、`iconToTab.team`、对应 import |
| `TopBar.tsx` | `TopView` 去掉 `team` |
| `components/TeamLogPage.tsx` | 删除文件（功能已并入任务页） |
| `i18n.ts` | 删掉 `nav.team` 与 `team.*` 文案（中英） |
| `styles.css` | 删掉 `.team-log`、`.team-msg`、`.tm-arrow`；`.team-row` 去掉多余的下边距（外层已有 14px 间距），新增 `.team-row-at` |

### 验证

- `npm run typecheck` 通过
- `npm test` 53 项全过
- `npm run build` 通过（0.2.2）
- 数据副本自检：任务页「助手之间」53 条，渲染为 `.team-row` 卡片（发→收 + 时间 + 原文），底部无输入框；左侧图标条只剩 助手/资料库/任务/插件/工作流/日程/队列/终端/浏览器/驱动

### 未验证 / 已知限制

- 没在安装版里点过（自检用的是构建产物 + 数据副本）
- 任务页的「助手之间」仍按任务成员过滤，消息本身没有任务 id（同 0.2.1 的限制）

---

## v0.2.1 · 2026-12-05 · 任务页真的能看到「助手之间的沟通」了

### 老板的问题

装了 0.2.0 后：助手页的分组折叠看到了，但**任务页里看不到沟通记录**。

### 查到的原因

0.2.0 的任务页只显示 `channel_messages`（老板在任务里说的话 + 负责人的回复）。
而左侧那个「沟通记录」页用的是 `messages` 表里 `sender_agent_id` 非空的行（助手互相 `send_message` 的记录）。
两套数据本来就不同源，所以任务页里"助手之间的沟通"一条都不会出现——不是老数据的问题，是我上一版接错了数据源。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/backend/mailbox.ts` | `listTeamMessages(limit, agentIds?)`：给了名单就只取「收或发在名单里」的消息（SQL 两个 IN，参数化，不拼字符串） |
| `src/backend/studio.ts` | `team.messages` 新增可选第二参数（助手 id 数组）；不传时行为跟以前一样（全量） |
| `src/renderer/components/ChannelView.tsx` | 任务页同时拉 `channels.messages` + `team.messages(300, 任务成员)`，按时间合并成一条沟通记录；助手互发的消息画成「发送者 → 接收者」并用左侧紫色细线区分；头部新增「全部 / 助手之间」切换；刷新按钮两个一起刷；切任务先清空再按新任务拉，不串台 |
| `i18n.ts`、`styles.css` | 新增文案与 `.team-msg` / `.tm-arrow` 样式 |
| `studio.test.ts` | 互发消息用例补两条断言：名单含 A 时能看到 A 的收发；名单里没有这些助手时返回 0 条 |

### 验证

- `npm run typecheck` 通过；`npm test` 53 项全过（含新增的两条过滤断言）
- `npm run build` 通过（0.2.1）
- 用 `BotStudio-data` 副本跑构建产物自检：见下方「真机自检结论」（截图 + DOM 计数）

### 未验证 / 已知限制

- 助手之间的消息没有「任务 id」字段（老数据也没有），所以任务页只能按**成员**过滤：同一个助手在两个任务里，它跟同一批人的沟通会同时出现在两边。要严格按任务隔离，得从源头在消息上记任务 id，这次没做
- 没在安装版里点过；自检用的是数据副本 + 构建产物

---

## v0.2.0 · 2026-12-05 · 助手按任务集合分组 + 输入不再被打断 + 任务页改成只读沟通记录

### 老板的三个问题

1. 助手多了以后，左边一长串人分不清谁是谁，要按「任务」成集合展示。
2. 输入时老被打断，打断后打字内容就没了；助手一开浏览器，界面直接跳到浏览器。
3. 任务页看起来像聊天（底部有输入框），应该只放这个任务的沟通记录 + 任务设置；切任务要显示各自的内容，任务之间不能串。

### 查到的原因（都有代码依据）

| 现象 | 根因 |
|---|---|
| 打字被打断、内容丢 | ① `App.tsx` 监听 `studio:open-browser` 后直接 `setView('browser')`，主区域切走 → `ChatView` 卸载，它的 `useState` 草稿随组件一起没了；② 草稿本来就是 ChatView 的局部 state，任何视图切换/重挂载都会清空 |
| 助手开浏览器就抢屏 | 同上：`studio:open-browser` 的处理器就是「切到浏览器页」。而浏览器 `<webview>` 只在浏览器页挂载，所以要让它后台可用，必须让它常驻 |
| 任务之间会串 | `channelMessages` 是单个数组，切任务时先渲染着上一个任务的内容，等 `channels.messages` 回来才替换；`channel-message` 事件也只按「当前选中的任务」写入 |
| 任务页像聊天 | `ChannelView` 自带输入框（`onSend` + `channels.send`），页面结构与助手对话一样 |

### 改了什么

| 文件 | 改动 |
|---|---|
| `App.tsx` | ① 浏览器改成**常驻宿主**：`browserMounted` 之后只挂一次 `<BrowserPanel>`，`view==='browser'` 才加 `.on` 显示，否则 `.bg`（`opacity:0; pointer-events:none`）留在后台——`window.__browserView` 一直都在，助手的浏览器工具照常能用，但不会把老板的页面顶掉；② 监听 `studio:open-browser` 只做 `setBrowserMounted(true)`，**不再切视图**；③ 草稿提到 App：`drafts[agentId:threadId]`，切视图、切助手、重挂载都不丢；④ 任务消息改成 `messagesByChannel` 按任务分桶，切任务直接读自己的桶，`channel-message` 事件按事件里的 `channelId` 落桶；⑤ 任务页不再传 `onSend`/`busy`，新增 `onReload` |
| `ChatView.tsx` | 输入框改成受控：`draft` + `onDraft` 由 App 持有；发送成功后清空草稿 |
| `ChannelView.tsx` | 删掉输入框、@ 成员下拉、发送按钮和相关 state；页面只剩「头部（任务名 / 成员 / 刷新 / 任务设置）+ 沟通记录」；空态文案改成「这个任务还没有沟通记录」 |
| `ConversationList.tsx` | 助手按**任务集合**分组：任务标题就是分组头（折叠箭头 + 任务名 + N 个助手 + 悬停出现「打开任务」）；任务按 `createdAt` 排序（稳定，不再因为最后更新时间乱跳）；置顶的助手不再被抽到顶部分组之外，而是在各自任务里排前面；点分组头折叠，点「打开任务」直接进那个任务的沟通记录 |
| `RightPanel.tsx` | 去掉右栏的「浏览器」页签（它会再挂一个 `<webview>`，把 `__browserView` 抢走）；浏览器统一走左侧图标条的整页入口 |
| `styles.css` | `.body{position:relative}`；`.browser-host.on/.bg`；任务页两行栅格（无输入框那一行）；`.task-group*` 分组头样式（深浅色都有 hover） |
| `i18n.ts` | 新增 `conv.agentCount`、`channel.openTask`、`channel.recordReadonly`、`channel.recordEmpty`、`channel.reload`（中英） |

### 验证

- `npm run typecheck`：通过
- `npm test`：53 项全过
- `npm run build`：通过（0.2.0）
- 真机自检（用 `BotStudio-data` 的**副本** + `--data-dir=` 跑构建产物，跑完已删除副本）：
  - 左栏抓到分组：`{"groupHead":["塔防游戏4 个助手"]}`，组下 4 个助手（我的PM / 阿策 / 小码 / 小美），截图确认是「任务标题 → 助手」两级
  - 模拟助手要浏览器：派发 `studio:open-browser` 后 `chatVisible:true`（聊天还在）、`browserHost:"browser-host bg"`、`getComputedStyle().opacity==='0'`、`window.__browserView` 存在
  - 点左侧「浏览器」图标：`hostAfterClick:"browser-host on"`、浏览器面板出现、聊天让位
  - 点分组里的「打开任务」：进入任务页，`composerInChannel:0`（无输入框）、`channelMsgs:4`、标题「塔防游戏」，截图确认头部只有「沟通记录」标签 + 刷新 + 任务设置

### 未验证 / 已知限制

- 没在安装版（打包后的 exe）里实际点过；上面是构建产物 + 数据副本跑的自检
- 任务页去掉输入框后，老板不能再直接在任务里发言；任务消息只能由助手（或定时任务）产生——这是按老板「不能有像助手输入的地方」的要求做的
- 草稿只存在内存里，重启应用会丢（按助手+对话分开存）
- 自检退出时日志里有一条 `database is not open`（`--screenshot` 模式在 `studio.close()` 之后还有一次 transact），是自检路径的关闭时序，正常使用不经过这条路径，未改

---

## v0.1.9 · 2026-12-04 · 点助手必定回到聊天 + 新增「沟通记录」页

### 改了什么

| 位置 | 改动 |
|---|---|
| `App.tsx` 的 `select()` | 点左侧任意助手，一律 `setView('chat')` + 回到助手区 + 清掉设置子页。以前只在当前是聊天页时才切，所以在浏览器 / 日程 / 工作流 / 插件 / 设置页点助手，主区域不动 |
| 新增 `TeamLogPage.tsx` + 左栏「沟通记录」图标 | 汇总**所有助手之间互发的消息**：发送者 → 接收者、时间、原文；可按助手筛选、可刷新；收到新消息（`chat-item` 事件）自动刷新 |
| `shared/types.ts`、`mailbox.ts`、`studio.ts`、`main/index.ts` | 新增 `team.messages` 接口：只取 `author_kind='agent'` 且带 `sender_agent_id` 的消息（老板/系统/自动化的不算），带收发双方名字 |
| `styles.css` | 沟通记录的卡片样式（深浅两套都走 `var(--line)` / `var(--bg-card)`） |
| `i18n.ts` | 中英文案 |

沟通记录页保留左侧助手列表（不收起），这样在上面看完对话，点任意助手就能直接跳回聊天。

### 验证

- `npm run typecheck`：通过；`npm test`：53 项全过（互发消息用例里加了 `team.messages` 断言：能看到 头头 → 测试、测试 → 头头）
- 真机自检（用你机器上 `BotStudio-data` 的副本跑评分版）：
  - 点左栏「沟通记录」→ 抓到 30 条助手间消息，首条「小美 → 我的PM」，与库内数据一致
  - 在沟通记录页点助手 → 回到聊天（`.composer` 出现、沟通页卸载）
  - 在浏览器页点助手 → 同样回到聊天

---

## v0.1.8 · 2026-12-04 · 改成「全权」后还在反复问：三个原因一起修

### 老板的问题

在对话头部把权限切到「全权」，正在等的命令没有立刻执行，后面还不断弹审批。

### 查到的原因（三条，都有代码依据）

1. **档位是开轮时的快照**：`Policy` 里存的是 `input.agent.access`，一轮对话开始时取的。
   中途改档位，这一轮后面的命令仍按旧档位判 → 继续问。
2. **已经挂起的审批没人结算**：切到全权只改了配置，那条正在等你的命令还挂在 `Attention` 里，
   必须再点一次才动。
3. **"发布/推送"的正则太宽**：`OWNER_ONLY` 里写了 `\brelease\b`、`\bdeploy\b`、`发布`、`付费` 这些词，
   于是 `dir release`、`git commit -m "release 0.1.8"`、`ls deploy` 全被判成"对外发布"，
   **任何档位都要老板批** —— 全权档下照样一直弹。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/backend/policy.ts` | 档位改成每次现取（`accessOf`），中途改档位立刻生效；`level` 也走同一个来源 |
| `src/backend/providers/direct.ts` | ① 新增 `getAgent` 依赖，`Policy` 接实时档位；② `OWNER_ONLY` 从"包含关键字"改成"只认真实对外动作"（`npm publish`、`git push`、`docker push`、`gh release create/upload`、`--publish always`、`vercel/netlify/firebase ... deploy`、`kubectl apply/delete`、`terraform apply`、`deploy.sh` 这类脚本），并提供 `isOwnerOnlyCommand()`；③ 「全权」档下 `schedule_routine`、`create_task` 不再弹审批（其它档位照旧） |
| `src/backend/studio.ts` | 老板改档位时，把"按新档位本来就不该问"的挂起审批直接放行（`#settleApprovalsByAccess`）；发布/付费（ownerOnly）和建助手（要选接口/模型）不代劳。另外：改档位不再清 provider 会话（以前切一下「全权」会把聊天上下文重置，等于制造断片） |

### 验证

- `npm run typecheck`：通过
- `npm test`：53 项全过（新增 5 项 `policy.test.ts` + 1 项端到端：改全权 → 挂起的命令自动放行并跑完；发布类审批仍挂着）
- **未验证**：安装包实机的界面点击（逻辑由上面的端到端用例覆盖）

### 仍然会问的三处（有意为之）

- 发布 / 推送 / 付费类：任何档位都必须老板本人批（这是「全权」文案里写明的例外）
- `browser_eval`（在网页里执行任意脚本）：一直需要本人批
- `create_agent`：要在弹窗里选接口和模型，没法替你选

---

## v0.1.7 · 2026-12-04 · 找到根因：styles.css 首行 `//` 注释把深色变量块整块吞掉

### 根因（实测，不是猜）

`styles.css` 第一行是 `// 深色界面样式。基准色：…` —— 这是 JS 注释，**不是合法 CSS**。
浏览器把 `// … :root` 当成一个选择器，于是紧随其后的整个 `:root { --bg: …; --bg-raise: … }`
被解析成「选择器匹配不到任何元素」的废规则。

后果：深色主题下 `--bg` / `--bg-raise` / `--line` / `--shadow-*` **全都没有值**。
0.1.6 里写的 `background: var(--bg-raise) !important` 属于「计算时无效（invalid at
computed-value time）」，会直接回落成 `transparent`，而且因为它是 `!important` 赢下了层叠，
**连 antd 自己的实色背景也被顶掉** —— 这就是「加了强制实色还是透明」的原因。
浅色一直正常，是因为 `:root[data-theme='light']` 排在 `*{}` 之后，能正常解析。

实测（Electron 自检窗口 + `--demo-eval` 读计算样式）：

| 项目 | 修复前 | 修复后 |
|---|---|---|
| `getComputedStyle(html).getPropertyValue('--bg-raise')` | `""` | `"#2a2a35"` |
| `body` 的背景 | `rgba(0, 0, 0, 0)` | `rgb(16, 16, 21)` |
| 打开后的 `.ant-select-dropdown` 背景 | `rgba(0, 0, 0, 0)` | `rgb(42, 42, 53)`（实色） |

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/renderer/styles.css` | ① 首行 `//` 注释改成 `/* … */`（根因）；② `.cal-empty` 的径向渐变从写死的深色 `rgba(30,30,36,.94)` 改成按当前主题底色算的 `color-mix(...)`，浅色下不再出现「黑色一团」；③ 深/浅两套都补齐 `--shadow-card` / `--shadow-pop` 与 `--ant-color-bg-elevated` / `--ant-color-bg-container` |
| `src/main/index.ts` | `autoUpdater` 的动态导入兼容 CJS：`mod.autoUpdater ?? mod.default?.autoUpdater`（见下） |
| `package.json`、`package-lock.json` | 版本 0.1.6 → 0.1.7 |

### 顺手修的一个真 Bug：自动更新在安装版里一直是坏的

0.1.6 安装版的 `main.log` 里每次启动都有：

```
[更新] 模块加载失败：Cannot set properties of undefined (setting 'autoDownload')
```

原因：`electron-updater` 是 CJS，导出用 `Object.defineProperty` 的 getter 定义，ESM 的
`import('electron-updater')` 静态分析不到命名导出，只能拿到 `default`，所以解构出来的
`autoUpdater` 是 `undefined`。已改为从 `default` 兜底取。**这条属于我没被要求的额外改动，如实记在这里，可单独回滚。**

### 验证

- `npm run typecheck`：通过
- `npm test`：47 项全过
- 深色自检截图：`.shots/verify-dd-dark6.png`（背景 #101015、顶栏/卡片有层次，下拉计算背景为实色）
- 浅色日历空状态：**只有计算样式证据**（`.cal-empty` 的渐变实测为 `#f6f6f9` 96% → 82% → 透明），
  没截到日历页截图 —— 测试数据里没有助手，界面停在引导向导，点不进日程页
- **未验证**：安装包 exe 实机（截图用的是本地构建的渲染产物）；自动更新修好后的实际拉取

---

## v0.1.6 · 2026-12-04 · 深色主题：下拉浮层实色化 + 层次感；版本号不再写死

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/renderer/styles.css` | ① 深色下 `.ant-select-dropdown` / `.ant-dropdown-menu` / `.ant-popover-inner` 强制实色 + 投影 + 边框，禁用 `backdrop-filter`；② 下拉项悬停/选中态用明确底色；③ 新增 `--shadow-card` / `--shadow-pop` 两级投影；④ 深色下设置项用卡片色 + 投影，顶栏/侧栏加内阴影，拉开前后层次；⑤ 原生 `select/option` 兜底配色，防止哪里用了原生控件又透明 |
| `vite.config.ts` | 构建时注入 `__APP_VERSION__`（取自 package.json） |
| `src/renderer/version.ts` | 新增，导出 `APP_VERSION` |
| `src/renderer/App.tsx` | 顶栏版本号不再写死 `0.1.0`，改用构建注入的真实版本 |
| `src/renderer/components/SettingsPage.tsx` | 「关于」里的版本号同样改为真实版本 |

### 背景

老板反馈：深色版很多下拉框是透明的，层次感不足；浅色版正常。

### 验证

- `npm run typecheck`：通过
- **未做真机视觉验收**：改动是纯 CSS + 版本注入，没有启动应用截图比对

### 未验证 / 风险

- 如果 0.1.6 装好后下拉**仍然透明**，说明问题不在 antd 浮层样式，需要老板提供新截图，我再按实际 DOM 查
- 投影在低对比度显示器上可能偏弱，需要实际看一眼再调

---

## v0.1.5 · 2026-12-04 · 升级不再丢数据 + token 优化（两批）+ 主助手「大脑」规则

### 一、数据目录迁出安装目录（防再次丢数据）

**事故记录**：2026-12-04 17:42 老板安装新版时，安装目录下的 `data\` 被清空，导致设置、4 个助手配置、全部聊天记录丢失。原因：数据目录原本设在安装目录内（`<安装目录>\data`），NSIS 安装新版本会先卸载旧版本、清理安装目录。

**修复**：
- 默认数据目录改为**安装目录的同级目录** `<安装目录的上级>\BotStudio-data`，卸载只清安装目录本身，删不到数据
- 升级时若新目录为空、旧 `<安装目录>\data` 有数据，自动复制迁移过去（留 `.migrated-from.txt` 标记）
- 用户手动改过数据目录（`data-location.json` 指针）的，仍然尊重原设置
- 开发模式路径不变（`~/.bot-studio`）

### 二、token 优化第一批

| 改动 | 原来 | 现在 |
|---|---|---|
| `read_file` 单次返回 | 最多 200KB（≈12万 tokens） | 最多 12,000 字，超了提示用 `offset` 继续读 |
| `browser_*` 工具定义 | 恒定下发 12 个 | 浏览器没开时不下发 |
| 会话摘要上限 | 2,800 字 | 1,400 字 |

### 三、token 优化第二批（前缀缓存友好）

- 历史从「固定 12 条」改为「按 24,000 字字符预算」截取，尽量保持前缀不变
- 运行时的历史条数上限 12 → 80，配合压缩（30 条/14,000 字触发）形成滚动窗口
- **长期记忆与技能清单从系统提示移到本轮用户消息**（系统提示逐字节稳定，前缀缓存才能命中）
- 长期记忆注入上限 4,000 → 2,000 字（全文仍在 MEMORY.md，可按需读）
- 技能索引描述截到 50 字，去掉插件来源的重复标注
- 目的：让服务商的前缀缓存（DeepSeek / GLM / OpenAI 均支持）稳定命中，已缓存部分的输入费约为 1/10

**实测固定开销**：系统提示 + 工具定义 8,778 字 → **6,876 字**（浏览器未开时工具 29 个 → 17 个），降约 22%；配合缓存命中，实际输入费还能再降一档。

### 四、主助手「大脑」规则

新增规则 19–22（所有内置助手生效）：

```
19. 你是团队的大脑：负责拆任务、派活、定验收标准、盯进度、验收结果。
    不要把该派人干的活自己揽下来；也不要把活派出去就不管。
20. 派活必须写清三件事：交付物是什么、什么时候要、怎么算合格。
    被指派的人只做分内事，做完回给发起人，不擅自扩大范围。
21. 队友交活先验收：看证据（文件、命令输出、测试结果），不合格就打回并说清差在哪；合格才向老板汇报。
22. 能本地做的事就用本地工具（读文件、跑命令、查本地知识库），不要把大段内容搬进对话；
    引用文件路径，只贴关键几行。
```

`buildAgentRules` 同步新增规则 13–16（自动建出来的助手也守这套）。

### 验证（真实执行过）

- `npm run typecheck`：通过
- `npm test`：47 项全部通过（其中「技能与记忆」用例已同步改为断言：记忆随用户消息注入、系统提示里不再出现记忆）
- 拦截请求实测：系统提示 1,941 字、工具 17 个 4,935 字，固定开销 6,876 字

### 未做 / 未验证

- **缓存命中率没有实测**（需要看服务商的用量明细，我这边拿不到账单）
- 历史变长后，对**不支持前缀缓存**的服务商会更贵（这是明确取舍：主流几家都支持）
- 数据目录迁移只做了代码逻辑和类型/测试验证，**没有在真实安装包上跑一次「旧 data → 新同级目录」的迁移**
- 17:42 丢失的数据无法恢复：库里全表 0 行，且不存在数据库备份；`data\agents\` 下只剩各助手工作区的 skills 文件

---

## v0.1.4 · 2026-12-04 · 队友讨论可被指令触发、会议出纪要、可设定定期例会

### 背景

老板要的三件具体事：

1. 我说「你们讨论一下」→ 他们真的互相讨论
2. 我说「让底下的人讨论一下」→ 真的分头讨论
3. 我要求「每周开会写报告」→ 真的按周期自动开、自动出报告

查证结论（改之前的真实状态）：

- **消息通道是通的**：`send_message` 能给队友发消息（进对方队列），设 `expects_reply=true` 后，对方答完 runtime 会自动把回复送回发起人并唤醒它（`runtime.ts` 的 `reply:` 投递）。
- **缺触发规则**：系统提示里只有一句「需要配合时用 send_message」，没有「老板说要讨论就必须真的开多人讨论」的约束，也没告诉助手队友有谁。
- **缺定时能力**：助手有 `create_task` / `create_agent` / `spawn_thread`，但**没有建定时任务的工具**，所以「每周开会」它自己排不了。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/backend/providers/direct.ts` | ① `DirectDeps` 新增 `teammates()` 与 `createRoutine()`；② 系统提示新增规则 12–18；③ 队友名单（名字 + 职责）注入提示词并排除自己；④ 新增工具 `schedule_routine`（name / cron / prompt / isolated），建任务前走老板审批 |
| `src/backend/studio.ts` | 注入 `teammates`（`agents.list()`）与 `createRoutine`（`routines.save`）；`buildAgentRules` 同步新增规则 7–12 |

新增规则（每个内置接口的助手都生效）：

```
12. 复杂、跨专业或有风险的问题，先和队友讨论再动手……
13. 讨论必须收敛：同一问题最多两轮往返；不要客套……
14. 讨论结束必须落成三句话——「结论 / 谁来做 / 怎么算做完（验收标准）」……
15. 同一件事不要重复开话题；队友没回时先做自己能做的部分。
16. 老板说「你们讨论一下 / 让底下的人讨论 / 开个会」时，必须真的发起多人讨论：
    给至少两位相关队友各发一条 send_message（expects_reply=true），写清议题与要他们回答的问题；
    不许自己一个人自问自答，也不许只问一个人就当作开过会。
17. 开会必须出纪要：写到工作区 docs/会议纪要-YYYY-MM-DD-<主题>.md，
    固定四块——议题、各人观点、结论、待办（谁做/何时完成/验收标准），然后把结论回给老板。
18. 老板要「每周开会 / 定期报告」时，用 schedule_routine 建定时任务
    （cron 按本机时区，如 0 9 * * 1 = 每周一 09:00），prompt 里写清议题、要问哪些队友、报告路径。
```

### 验证（真实执行过）

- `npm run typecheck`：通过
- `npm test`：47 项全部通过
- 拦截请求读系统提示：规则 12–18 已出现；队友名单已注入且排除了自己

### 未做 / 未验证

- 没有真机跑一次「两个助手实际来回讨论并产出纪要」（要花模型额度，未擅自跑）
- 没有真机等到 cron 触发（cron 解析与调度沿用原有 `routines` 模块，未新增测试）
- 讨论轮次靠提示词约束，不是代码熔断；模型不守规矩仍可能多绕几轮
- 只覆盖内置接口（direct）的助手；Claude CLI 等外部驱动的提示词不在本次范围

---

## v0.1.3 · 2026-12-04 · 每个助手可以绑定自己的接口与模型

### 背景（老板的核心要求）

「助手可以使用不同的模型」——一个助手用 DeepSeek，另一个用智谱 GLM，互不影响，不能因为切换接口就串。

v0.1.2 及以前的问题：助手的 `model` 是各自存的，但**接口地址与密钥是全局的**。切了接口，老助手的模型名还在，于是拿 GLM 的模型名去问 DeepSeek，报 400 `The supported API model names are …`。

### 改了什么

| 文件 | 改动 |
|---|---|
| `src/shared/types.ts` | `AgentConfig` 新增 `profileId?: string`（这条助手用哪条接口；空 = 跟随当前启用）；IPC 增加 `profiles.models` |
| `src/backend/agents.ts` | `CreateAgentInput` 增加 `profileId`，`create()` 落库 |
| `src/backend/studio.ts` | `agents.create` / `agents.update` 接收 `profileId`；新增 `profiles.models`（按接口 id 查该接口真实可用模型，不切换启用项）；`createAgentForParent` 改为**只给新助手绑接口**，不再偷偷切换全局启用接口 |
| `src/backend/providers/direct.ts` | 新增 `#endpoint()`：优先用助手绑定的接口（baseUrl + apiKey），没绑定才回落到当前启用的接口；模型名不匹配时把服务端英文报错翻成中文可操作提示 |
| `src/renderer/components/CreateAgentView.tsx` | 选「内置接口」时可再选**接口**，模型下拉按该接口实时拉取；创建时带上 `profileId` |
| `src/renderer/components/AgentSettings.tsx` | 助手设置里新增「接口」选择，模型改成下拉（可手填），保存 `profileId` |
| `src/renderer/i18n.ts` | 新增 `create.profile`、`agent.profile`、`agent.profileHint`（中英） |

### 验证（真实执行过）

- `npm run typecheck`：通过
- `npm test`：47 项全部通过
- 用假接口拦截请求，验证路由（不花钱、不联网）：

| 场景 | 实际请求地址 |
|---|---|
| 绑定智谱接口 + `GLM-5.3-Flash` | `https://open.bigmodel.cn/api/paas/v4/chat/completions` |
| 绑定默认接口 + `deepseek-flash` | `https://api.deepseek.com/v1/chat/completions` |
| 不绑接口（跟随当前启用） | `https://api.deepseek.com/v1/chat/completions` |
| 模型与接口对不上 | 提示改为中文：「模型名和接口对不上：这个助手用的是「GLM-5.3-Flash」，但当前接口只支持 deepseek-flash, deepseek-v4-pro…」 |

### 未做 / 未验证

- 未在真机上实际用智谱接口跑一轮对话（只用假接口验证了路由与报错文案）。
- 界面上「接口」下拉的显示效果未截图核对。
- 老助手（v0.1.2 之前创建）没有 `profileId`，默认跟随当前启用接口；「架构审计员」需要手动把接口选成智谱那条才能用 GLM。

---

## v0.1.2 · 2026-12-04 · 修复工具调用第二轮 422（missing field `type`）

### 现象

对话正常，但只要模型调用工具（如 `list_dir`），下一轮请求就报：

```
模型接口 HTTP 422：{"error":{"message":"Failed to deserialize the JSON body into the target type:
messages[4]: missing field `type` at line 1 column 4673", ...}}
```

索引会随历史增长变成 `[5]`、`[6]`，表现为「一用工具就坏，越聊越坏」。

### 根因（已用真实请求复现验证）

- 流式解析里聚合工具调用时只建了 `{ id, function: { name, arguments } }`，**漏了 `type: 'function'`**（`direct.ts` 的 SSE 聚合处）。
- 下一轮把这批 `tool_calls` 原样塞回 `messages` 发给 DeepSeek；它的 Rust 后端反序列化要求 `tool_calls[].type` 必填，缺了就整体 422 拒收。
- 非流式分支拿到的是服务端完整字段，所以 v0.1.1 加流式输出后才暴露，属于回归。

反查证据（对 `api.deepseek.com` 发构造请求）：

| 构造的消息 | 返回 |
|---|---|
| `tool_calls:[{id,function:{...}}]`（无 type） | **422 missing field `type`**（与线上一致） |
| 同样但带 `type:'function'` | 200 |
| content 为对象而非字符串 | 422 `content should be a string or a list`（不同的错，可排除） |

### 修复

| 文件 | 改动 |
|---|---|
| `studio/src/backend/providers/direct.ts` | ① `ToolCall` 增加可选 `type` 字段并注释原因；② SSE 聚合时初始化 `type: 'function'`；③ 聚合结果 map 时强制补 `type: 'function'`；④ 回传 `messages` 时统一走 `normalizeToolCall()`（补 `type`、`id`，并把 `arguments` 保证为字符串）；⑤ 不再直接回传服务端原始 `msg.tool_calls` |

### 验证（真实执行过）

- `npm run build:node`：通过
- `npm run typecheck`：通过
- `npm test`：47 项全部通过
- **真机复现验证**：用同一套设置与真实历史跑 `runTurn`，让模型调 `list_dir`：
  - 修复前：第二轮 422
  - 修复后：第 1 轮 200、第 2 轮 200，工具事件 `tool-started`/`tool-completed` 正常，模型基于结果给出回答
- 抓包核对回传体：`"tool_calls":[{"id":"call_00_...","type":"function","function":{"name":"list_dir","arguments":"{\"path\": \"D:/mybot\"}"}}]`
- 打包 `Bot Studio-0.1.2-x64.exe` 并发布到 GitHub Release

### 未做 / 未验证

- 只用 DeepSeek（`deepseek-flash`）验证；其它 OpenAI 兼容服务的工具调用未逐个回归。
- 未做全新安装后的界面级实测（仅后端链路验证 + 打包核对）。

---

## v0.1.1 · 2026-12-04 · 聊天体验对齐 Trae（图片/多行/思考/停止/插队/审批档位）

### 1. 输入框上传图片，并真正传给模型

| 文件 | 改动 |
|---|---|
| `studio/src/main/index.ts` | 新增 IPC `studio:pick-files`（选图片/文件）、`studio:read-file-data`（读成 data URL 供预览）；后者只允许「界面选过的文件」或「数据目录内的附件」，防止变成任意文件读取 |
| `studio/src/preload/index.cts` | 暴露 `pickFiles` / `readFileData` / `filePath`（拖拽取真实路径） |
| `studio/src/shared/types.ts` | `StudioApi` 增加上述三个方法；`SendMessageInput.attachments`、`TurnInput.attachments` |
| `studio/src/renderer/api.ts` | 三个方法的渲染进程封装 |
| `studio/src/renderer/components/ChatView.tsx` | 图片按钮、拖拽上传、缩略图预览、逐张删除 |
| `studio/src/backend/studio.ts` | `chat.send` 允许「只有附件、没有文字」；附件仍走 `transfers` 复制 + sha256 校验 |
| `studio/src/backend/providers/direct.ts` | 用户消息组装成 OpenAI 多模态格式 `[{type:'text'},{type:'image_url',image_url:{url:'data:...'}}]`；历史消息里的附件降级为 `[附件 文件名]` |
| `studio/src/backend/transfers.ts` | MIME 表补 `.bmp` |

### 2. 输入框支持多行

- `ChatView.tsx`：`Input` 改为 `Input.TextArea`，`autoSize={{minRows:1,maxRows:10}}`。
- Enter 发送、Shift+Enter 换行（原逻辑保留，只换了控件）。
- `styles.css`：`.composer` 改为纵向布局，新增 `.composer-line`、`.attach-row` 等。

### 3. 思考过程 / 操作步骤可视化

| 文件 | 改动 |
|---|---|
| `studio/src/shared/types.ts` | `ChatItem.kind` 增加 `'thinking'`，增加 `thinkingDone` |
| `studio/src/backend/providers/direct.ts` | `#chat` 改为 **SSE 流式**：`stream:true`，逐行解析 `data:`；`delta.content` → `text-delta`，`delta.reasoning_content` / `delta.reasoning` → `reasoning-delta`；服务端不返回 `event-stream` 时自动退回一次性 JSON |
| `studio/src/backend/runtime.ts` | `#onProviderEvent` 处理 `reasoning-delta`，按 `ci-reason-<turnId>` 聚合；正文开始输出时把思考块标记 `thinkingDone`；回合结束时统一收尾 |
| `studio/src/renderer/components/ChatView.tsx` | 新增 `ThinkingBlock`（流式时展开、结束后自动收起、可手动开合）；工具步骤仍按回合折叠为「N 个步骤」 |

### 4. 停止按钮

- `ChatView.tsx`：助手 `working` / `waiting` 时显示红色「停止」（`StopOutlined`），调用 `chat.interrupt`。
- `runtime.ts`：中断不再报红色错误，改为一条灰色提示「这一轮被中断（上下文已保留）」。

### 5. 插队（排队语义对齐 Trae）

| 位置 | 行为 |
|---|---|
| 输入框「排队发送」 | 普通入队，当前回合跑完再接 |
| 输入框「插队 ⚡」 | 新消息排到队首（`mailbox.reorder`），并立即 `runtime.interrupt` 当前回合 |
| 右侧队列面板 | 排队中的条目可「置顶」「上移」（`queue.reorder`） |

- `studio/src/backend/studio.ts`：`chat.send` 新增 `front:true` 分支。
- `studio/src/backend/runtime.ts`：**上下文不丢**——被中断时，已流出的半截回答会以「（这条回答被中断，后续按老板的新指令继续）」落库，下一轮历史里仍能看到。
- `studio/src/renderer/components/QueuePanel.tsx`：置顶/上移按钮。
- `studio/src/renderer/App.tsx`：`send(text, attachments, front)`，发送后立即刷新会话，自己的消息马上可见（后端原本不为「自己发的消息」推 chat-item）。

### 6. 权限审批档位

- `ChatView.tsx`：右上角新增权限下拉（对齐 Trae 的三种模式）：
  - 先询问（手动审批）
  - 仅工作区（工作区内自动放行，越界才问）
  - 全权（完全访问；发布/付费类动作仍只有老板能批）
- `App.tsx`：切换后调 `agents.update { access }`。
- 审批卡片沿用已有 `PendingCard.tsx`（允许一次 / 拒绝），未改动其逻辑。

### 7. 文案与样式

- `studio/src/renderer/i18n.ts`：新增 `chat.addImage / queueTip / jumpTip / dropHint / thinking / thought / running`、`queue.top / up / jumpLabel / jumpWhere`；`chat.sendTo` 补充操作提示。
- `studio/src/renderer/styles.css`：`.composer-line`、`.attach-row/.attach-chip`、`.att-img`、`.think*`、`.access-btn/.access-item`、`.stop-btn`、`.send-btn.ghost/.jump`。

### 版本与打包

- `studio/package.json`、`studio/package-lock.json`：版本 `0.1.0` → **`0.1.1`**。
- 产物：`studio/release/Bot Studio-0.1.1-x64.exe`（165.3 MB，2026-12-04 16:52 生成，FileVersion = 0.1.1）。
- 打包命令（**必须是离线方式**，见下方「踩坑记录」）：

```powershell
cd e:\AIxiangmu\bot\studio
$env:BOT_UPDATE_URL='https://example.com/updates'
npx electron-builder --win --publish never --config.electronDist="e:\AIxiangmu\bot\studio\node_modules\electron\dist"
```

### 发布记录（2026-12-04）

- 发布仓库：https://github.com/mfy0706/Bot-Studio
- 方式：本地新建 git 仓库（`main`），**强制覆盖远程 main**（`cef1d46..2b6d1b7`），远程原有文件全部清除。
- 提交：`2b6d1b7 Initial commit: Bot Studio 0.1.1`，117 个文件（`release/`、`dist/`、`node_modules/`、`.shots/` 按 `.gitignore` 排除）。
- Release：[v0.1.1](https://github.com/mfy0706/Bot-Studio/releases/tag/v0.1.1)，附件 `Bot-Studio-0.1.1-x64.exe`（173,344,186 字节，sha256 `fb2528f1…d0c1e`）。
  下载：https://github.com/mfy0706/Bot-Studio/releases/download/v0.1.1/Bot-Studio-0.1.1-x64.exe
- 发布内容清理：全仓库移除 19 处 OpenBot 字样（`package.json` 描述、`i18n.ts` 中英文案、12 个源码文件注释），复查 0 处残留。
- README 重写为**中英双语**（徽章、功能表、快速开始、隐私说明、开发打包、已知限制）。
- 环境事实：本机 `github.com` 直连不通（超时/重置），`api.github.com`、`uploads.github.com` 可用；本次走本机代理 `127.0.0.1:10809` 完成推送与上传。

### 踩坑记录（2026-12-04）

1. **直接用 `npm run dist` 会失败**：脚本里是 `--publish always`，会尝试上传更新包；更新地址是占位值 `https://example.com/updates`，必然失败。本地打包应改用 `--publish never`。
2. **第一次打包报 `read ECONNRESET`**：electron-builder 去下载 Electron 45.5.0 运行时被网络重置。
   解决：加 `--config.electronDist="...\node_modules\electron\dist"`，直接复用本机已有且版本一致的运行时，全程离线。
3. 打包**没有代码签名证书**，exe 未签名，Windows SmartScreen 会提示「未知发布者」。
4. 打包时日志里 `duplicate dependency references` 是 electron-builder 的提示，不影响产物，未处理。

### 验证记录（真实执行过）

- `npm run build`：通过（tsc + vite）
- `npm run typecheck`：通过
- `npm test`：47 项全部通过
- 用演示数据 `--data-dir` 启动并截图：聊天头部、权限下拉、输入区、发送按钮布局正常
- `electron-builder --win --publish never --config.electronDist=...`：**退出码 0**，生成 0.1.1 安装包并核对版本号

### 本次「未做 / 未验证」——不要当成已完成

1. 安装包**已上传到 GitHub Releases 作为公开下载**；但没有代码签名，也没有接入自动更新服务器。
2. 流式解析只按 OpenAI 兼容的 SSE 规范实现；各家私有格式（Claude CLI 等）未逐个真机验证。
3. 思考内容能否出现，取决于模型是否返回 `reasoning_content`（如 DeepSeek / GLM 深度思考模型）；不返回的模型不会显示思考块。
4. 图片能否被「看懂」取决于模型是否支持视觉输入；纯文本模型会收到图片但无法理解。
5. 剪贴板粘贴图片（Ctrl+V）未实现，只支持按钮选择与拖拽。
6. 0.1.1 安装包只验证了「打出来、版本号对」，**没有做全新安装后的功能实测**。

---

## 回滚办法

`studio/` 已是 git 仓库（2026-12-04 建），远程 `origin` = https://github.com/mfy0706/Bot-Studio.git，主分支 `main`。
优先用 git 回滚；`.backup` 快照作为补充。

1. 本次改动前的文件快照：无（改动前未做快照，这一点如实说明）。
   本次改动**之后**的可运行状态快照在：
   `.backup/20261204-162222-chat-ux-vision/`（13 个源文件，保留原相对路径）。
2. 要回滚某一次改动：按下表把对应文件整份替换回去（若下次已做备份，则从对应 `.backup/<时间戳>-<名字>/` 取）。
3. 回滚后必须重新执行：`npm run build`、`npm run typecheck`、`npm test`。

以后每次改动都应：
1. 改动前把要动的文件复制到 `.backup/<yyyyMMdd-HHmmss>-<一句话说明>/`；
2. 在本文件顶部加一条新记录（含改动文件、验证结果、未验证项）。

---

## 记录模板（复制使用）

```md
## vX.Y.Z · YYYY-MM-DD · 一句话说明

### 改了什么
- 文件：具体改动

### 验证
- [ ] npm run build
- [ ] npm run typecheck
- [ ] npm test
- [ ] 界面实测（怎么测的、看到什么）

### 未做 / 未验证
- ...

### 回滚
- 改动前快照：.backup/<时间戳>-<名字>/
```
