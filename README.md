# Ottonews

Ottonews 是一个独立的单用户德语新闻阅读器。每天按柏林时间生成一期固定简报，从 RSS 取得原始材料，并根据你的新闻评分和查词记录分别调整推荐及阅读难度。界面以手机浏览器为主，查词结果提供中文释义和原句语境。

## 本地运行

需要 Node.js 24 和 npm。已有 `.env` 时保留其中的设置。首次安装可用 `.env.example` 创建本机的 `.env`。

```sh
npm ci
npm run build
npm start
```

打开 [本机 Ottonews](http://127.0.0.1:8787)。服务器把数据写入 `data/ottonews.sqlite`。如果只想试用界面或诊断 RSS，无需设置模型。要生成简报和查词，请在服务端填写 `OTTO_AI_PROVIDER`、`OTTO_AI_MODEL` 和对应的 `OPENAI_API_KEY` 或 `DEEPSEEK_API_KEY`。模型需要支持 `/chat/completions` 的 JSON 对象输出。可用 `OTTO_LOOKUP_MODEL` 单独指定查词模型。服务端可按配置的每百万 Token 单价估算成本，价格未设置时只保留 Token 用量。

在 **Einstellungen** 中可配置采集间隔、简报时间、推荐比例、难度及来源。默认每 60 分钟采集，07:45 开始生成，目标 12 篇文章。初始采用 B1+，实验生词率设为 5%–8%，主观难度校准关闭。简报已发布后，新的兴趣分数只影响后续简报。候选不足时发布较短的一期，缺少可靠改写时保留状态并重试。

```sh
npm run ops -- probe      # 实测注册表中的 Feed，仅输出诊断统计
npm run ops -- collect    # 手动采集已启用的 Feed
npm run ops -- briefing   # 尝试生成今天的正式简报，会调用已配置的模型
npm run ops -- sources    # 查看采集质量和失败记录
npm run ops -- status     # 查看后台任务最近状态
npm test
```

### 阅读和导出

- 在 **Heute** 给标题打 1–5 分。点击标题进入正文，也可以直接跳过。
- 点按德语单词显示中文释义、原句和不规则动词变位。手机上长按并拖动可选短语，桌面浏览器可拖选文字。查词成功即记录一次生词标记，可另存到词库作为 Anki 卡片。相同文章同一位置的重复操作会复用既有记录。
- 在 **Wörter** 搜索和筛选词汇，或导出保存的卡片。导出 TSV，iPhone 和 iPad 优先使用 CSV 和系统分享。导入为 `Basic`，使用 `Ottonews::Deutsch` 牌组和独立 GUID。
- 在 **Archiv** 查看发布时的标题和正文。在 **Statistik** 查看推荐命中率、评分覆盖、预测误差、每日生词率和模型变化。

## 常驻部署

Ottobook 的 GitHub Pages 能托管静态阅读器。Ottonews 的 SQLite、服务端密钥和定时任务需要一个常驻进程。可在已有的 Linux 主机、NAS 或私有服务器运行单容器，通过 HTTPS 私网反向代理供手机访问。

1. 在部署主机的 `.env` 配置模型和强随机 `OTTO_PASSWORD`。如代理会改写 `Host`，请填写手机实际访问的 HTTPS 地址作为 `OTTO_ORIGIN`。
2. 运行 `docker compose up -d --build`。Compose 把端口绑定到宿主的 `127.0.0.1`，使用 `ottonews-data` 卷保存数据，并在宿主重启后拉起进程。
3. 在已经加入你私网的宿主上启用 HTTPS 反代。例如已配置 Tailscale 的主机可以运行 `tailscale serve --bg 8787`，在手机加入同一私网后打开命令返回的 HTTPS 地址。应用登录用户名为 `otto`，密码使用 `OTTO_PASSWORD`。 [Tailscale 私有 Docker 服务文档](https://tailscale.com/docs/solutions/host-private-server-docker)
4. 通过 `docker compose logs -f ottonews` 或界面的后台任务列表检查首期简报。用 SQLite 在线备份功能备份数据库，或暂停容器后备份整个数据卷。恢复时使用同一个数据卷，保持单个写入服务。

注册表的来源许可按私人使用来配置。服务端只向浏览器发送改写内容和署名。本项目的部署配置默认仅在回环地址发布容器端口。注册表变更、源站许可和模型调用费用的说明见 [实现与验收记录](docs/implementation.md)。

## 代码结构

| 路径 | 职责 |
| --- | --- |
| `config/feeds.json` | 官方 Feed 地址、条款、来源分类及启用权限 |
| `server/feeds.ts`、`server/features.ts` | RSS 采集、清洗、去重、质量与内容特征 |
| `server/interest.ts`、`server/language.ts` | 独立的兴趣模型和词汇模型 |
| `server/jobs.ts`、`server/ai.ts` | 调度、固定简报、改写、来源校验和 LLM 缓存 |
| `server/migrations`、`server/reader.ts` | SQLite 迁移、阅读、评分与词汇事件 |
| `src`、`shared` | Vite 移动端阅读器与共用类型、选词和释义组件 |
