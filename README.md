# 模型响应自动兼容 — DSH

`dsh-cc-relay` 将模型返回的思考标签、协议 JSON 和外部客户端日志转换成 DSH 的思考块、正文和工具记录。继续使用已有模型即可，无需创建新的提供方。

**当前版本：0.6.1** · 已在 DSH `0.3.0-rc.1` 验证。[查看更新记录](CHANGELOG.md)

## 快速开始

1. 在 DSH 的「插件」中启用「模型响应自动兼容」，然后照常向已配置的模型提问。默认只转换回复，不改变请求协议。
2. 想查看转换次数，打开插件详情页的「思考转换统计」。需要原样显示标签或 JSON 时，可在配置中分别关闭 `reasoningTags` 或 `structuredJson`。
3. 只有在网关支持 Anthropic Messages 时，才需要在详情页的 `/v1/messages` 区域点 **＋** 添加模型。移除后，下一次请求就会恢复原协议。

从 0.5.0 升级会沿用已保存的模型名单和配置。仍在使用 DSH `0.2.2-rc.5` 的用户请保留插件 `0.5.0`。

## 自动处理什么

- 回复开头的 `<thinking>`、`<think>`、`<analysis>`、`<reasoning>` 包裹，转换到 DSH 的独立思考区；支持标签和内容分散在多个流增量中。正文中讨论标签、Markdown 代码和引用不作此转换。
- 完整的 Anthropic Messages、OpenAI Chat Completions / Responses 的 JSON 或 SSE 文本，转换为 DSH 文本、思考和工具请求记录。支持以心跳注释、`id:` 或 `retry:` 开头的 SSE；Chat 流中连续同类增量合并显示，不会把每个思考片段都计为一个思考块。
- Claude Code `stream-json` / Agent SDK 的 assistant、stream_event、tool_result、result，以及 Codex `exec --json` 的 reasoning、agent_message、命令、文件与 MCP 记录，转换成可读消息。流事件与最终快照避免重复展示。
- 原适配器已经正确生成的思考、工具调用、用量、错误和取消继续通过。转换不产生额外模型请求。

纯文本里的 JSON 工具请求默认显示为「未执行」记录；原生 DSH 工具调用保持正常执行。代码示例和真正的 JSON 调用在内容上可能完全一样，自动识别形状不能确定其用途。

如果某个上游明确把完整模型协议 JSON 当作实际调用返回，可在插件高级设置中开启 **allowJsonToolCalls**，这是所有模型共用的一个总开关。开启后，完整 JSON 中的客户端工具请求只有在名称、参数匹配本次请求实际声明的工具时，才转换为 DSH 工具调用，之后仍由 DSH 执行及审批。不要用于经常要求模型原样展示工具协议示例的会话。

Claude Code 和 Codex CLI 的工具活动始终是观察记录，不参与上述执行开关：它们已由外部客户端负责，不能再执行一次。未声明工具、未知参数、无效 JSON、缺少结束标记、截断或失败响应不生成新调用；不递归解析回答字符串里的 JSON。

## 思考转换统计

在 DSH 左侧「插件」打开「模型响应自动兼容」详情页，找到「思考转换统计」。统计显示本次插件运行的总数，以及思考标签、Claude Code / Agent SDK、Codex、Anthropic Messages、OpenAI Chat Completions 和 OpenAI Responses 的分项。界面打开时每约 5 秒更新。

每个**由本插件实际输出的非空 DSH 思考块**记 1 次，不按标签字符、流片段、请求数或 token 数计算。同一回复产生多个独立思考块时分别计数；连续标签若合成同一个思考块则只计 1 次。模型已原生输出的思考块、普通正文、工具块和没有完成输出的块不计入。

计数保存在宿主内存，覆盖本次插件激活后的模型调用。刷新网页不会清零；重启 DSH 或重新启用插件会清零。不回查历史，不记录回复内容、工具参数或密钥，也不额外调用模型。无 Web 传输的宿主仍可正常转换响应。

## 按模型使用 `/v1/messages`

打开 **插件 → 模型响应自动兼容**，在统计下方点 **＋**，搜索并选中模型。名单按「提供方 ID + 模型 ID」保存，刷新或重启后保留；移除后下一次请求恢复原协议。保存时不会调用模型。聊天中仍选原来的模型，不会出现额外提供方。

选择器只列出本机 DSH 中已配置模型列表、基础地址及 API Key 引用的 pi-ai 自定义 OpenAI 兼容网关。**请确认网关本身对该模型支持 Anthropic Messages，并接受同一密钥的 `x-api-key` 认证。** 地址沿用原网关的协议、主机、端口和路径前缀，SDK 发送 `POST /v1/messages?beta=true`；不会跟随重定向，也不会因失败自动切回原协议。已走 Messages 的原生通道、账号/OAuth 通道不受影响。

选中请求仍使用原模型 ID 和已选择的推理档位，由内置的 Messages SDK 编码；思考预算和签名遵循 Messages 语义。历史的异协议签名不直接复用，启用或移除可能改变上游缓存命中。失败可在本区移除该模型；不会修改原提供方配置或凭据。

对支持图片的模型，Messages 路由沿用网关配置中的图片尺寸、单图字节上限 `requestImageMaxBytes` 和预算分摊数量 `requestImageBudgetCount`。无需在本插件重复配置。

## 请求与范围

默认只包装公开的 `llm/stream` 事件，未选择的请求调用一次 `next()`，保留原适配器行为。仅对显式选中的模型使用隔离的 Messages 适配器；它按请求解析原密钥引用，不记录或返回密钥，不重写存量历史。

响应内容兼容不会解除站点的客户端准入限制。如果原适配器在得到文本之前就因鉴权或协议不匹配而失败，外层转换无法取回已被丢弃的原始 HTTP/SSE 数据。

转换只发生在本次模型输出上，旧会话日志不会改写。已转换内容不复用旧原生 replay/signature，避免旧签名与新内容错配；下次发送由原适配器按 DSH 标准消息重建，部分协议可能省略没有有效签名的历史思考。未转换的内容保留原 replay。

停用或卸载后，后续请求恢复原适配器输出；已经开始的请求会完成进入时的转换。网络取消仍由原适配器及调用方负责。

## 配置

默认自动处理响应，Messages 名单为空；可在详情页维护，或用下列字段配置：

```yaml
reasoningTags: true
structuredJson: true
allowJsonToolCalls: false
maxStructuredChars: 2097152
messagesRoutes: [] # 元素格式：{ provider: 供应商ID, model: 模型ID }
```

如果要展示原样的标签示例，关闭 `reasoningTags`；如果需要保留原始协议 JSON、JSONL、SSE，关闭 `structuredJson`。后者同时阻止从纯文本生成工具请求，即使 `allowJsonToolCalls` 已开启。两个选项互不依赖，都不关闭原生工具调用或原生思考。修改后从下一次请求起生效。

`maxStructuredChars` 是候选 JSON 的缓冲字符上限。超出时按原文输出，不截断普通回复、不限制 token 总量或工具次数。异常交错流的等待队列也受此预算保护。普通文本即时流出；候选 JSON 等完整结束后才进行原子转换。用量快照即时透传，只使用原请求用量，内层 JSON 的计费记录不会重复相加。

旧版 `baseURL`、`models`、`apiKeyEnv`、`compatibility`、`ccOnlyModels` 等字段在 0.3.0 中不再起作用；已保存的原提供方与凭据不受影响。原先只配置在独立 `cc-relay` 下的模型需要在 DSH 普通提供方中配置后使用。

## 兼容修复与验证

0.6 系列声明 `engines.dsh: ^0.3.0-rc.1`，本次验证目标为 `0.3.0-rc.1`。使用 `@deepseek-ai/dsh-credentials` 的 `normalizeApiKey` 替代已移除的旧接口，不需要版本豁免。0.6.1 兼容本机桌面配置解析的 Schemastery `3.18.5` 和宿主内置的 `3.20.0`，无需调整其他插件的依赖。

在当前安装启动的终端中运行：

```sh
npm run check
npm test
```

测试使用 `DSH_INSTALL_DIR` 定位当前 Harness，在桌面版使用 `DSH_NODE_EXECUTABLE` 指向的 Electron 读取 ASAR 内真实模块。`CC_TEST_SCHEMA_ROOT` 可指向 profile 中的 Schemastery 包目录，以分别复验实际插件依赖和 Host 内置依赖。

回归使用 DSH `0.3.0-rc.1` 的 Cordis waterfall、`LlmRuntime.prepareCall`、`BlockAssembler` 和 Host Connection。Messages 用例用内存网关记录内置 SDK 发出的请求并返回合成 SSE，验证同名模型隔离、并发请求、移除恢复、网关地址和认证头、配置操作以及所有者权限。

0.6.1 的 35 项回归测试已在宿主和桌面配置的两种 Schemastery 版本下通过。测试使用合成响应和本地适配器，不调用真实模型站点。

## 格式资料

- [Claude Code headless 与 JSON 输出](https://code.claude.com/docs/en/headless.md)
- [Agent SDK 流式输出与完成快照](https://code.claude.com/docs/en/agent-sdk/streaming-output.md)
- [Claude SDK 工具执行循环](https://code.claude.com/docs/en/agent-sdk/agent-loop.md)
- [Anthropic Messages 流式协议](https://platform.claude.com/docs/en/build-with-claude/streaming.md)
- [Codex exec JSONL 事件源码](https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs)
- [OpenAI Responses 输出类型](https://github.com/openai/openai-python/tree/main/src/openai/types/responses)

## Contributors

- [@TZYCeng](https://github.com/TZYCeng)
- Claude（AI 助手）
- GPT（AI 助手）

## 许可

插件采用 [MIT 许可](LICENSE)。[模型插画](docs/model-artwork/) 仅用于项目文档，不随插件安装包分发。
