# tvbox-src

聚合互联网公开的 TVBox 配置源，提取其中的站点（csp / 采集站），对站点做**真实测速**
（接口连通 → m3u8 分片吞吐），并按「播放速度 + 更新速度」综合评分输出 **Top 66 站点**
的 `config.json`，供 [FongMi TV](https://github.com/FongMi/TV) 直接订阅。

- 单文件 `daily.mjs`，**零第三方依赖**，Node 18+ 即可运行
- 连通性 ≠ 播放性：排名依据真实 m3u8 分片吞吐（低于 0.8 Mbps 硬淘汰），不是接口响应快慢
- **无播放证据不进榜**：没测到真实速率的站一律不凑数，验证不足 66 就少发，报告写明缺口
- **清晰度检测**：HLS `RESOLUTION` 优先，缺失时用 ffprobe 抽样兜底；480p 按 0.88 折算总分
- 热度对照豆瓣热播榜，完结老片不计时效分
- A/B 主机安全：`filter.blockedHosts` 硬过滤 + 可疑特征只标不删
- 全量测试全绿，纯函数分层（抓取/解码/探测/播放/评分/过滤/发布）

## 使用方式

### 1. VPS 一键部署（Ubuntu/Debian，需 root）

```bash
curl -fsSL https://raw.githubusercontent.com/aucrazy-p/tvbox-src/main/deploy/install.sh | bash
```

脚本做四件事：装 Node≥18（VPS 默认没有）→ 克隆代码到 `/opt/tvbox` → 装 systemd 定时
（每天 06:00）→ 打印 `config.json` 完整路径（1Panel 建站直接用）。不会覆盖已有的 `runtime.json`。

装完得到 `tvbox` 菜单命令：

| 命令 | 作用 |
|---|---|
| `tvbox status` | 状态 / 下次运行时间 |
| `tvbox run` | 前台跑一次并实时打印步骤（`--dry-run` 只跑不发布，Ctrl-C 可中断） |
| `tvbox paths` | 查看 JSON 完整路径 |
| `tvbox logs` | 查看日志 |
| `tvbox config` | 编辑 runtime.json |
| `tvbox publish` | 手动重新发布 |
| `tvbox test` | 自检 |
| `tvbox uninstall` | 卸载 |

典型流程：装完 → `tvbox` 菜单 6 填发布目录（1Panel 网站根目录）和订阅域名（`publicBaseUrl`）→ `tvbox run` →
FongMi 配置地址填 `https://<你的域名>/config.json`。订阅域名不填则不会生成 `mrbone.json`。

**建议用多仓地址订阅**（FongMi 才会显示自定义名字）：

```
https://<你的域名>/mrbone.json
```

`mrbone.json` 内容形如 `{"urls":[{"name":"Mr.Bone","url":".../config.json"}]}`。
单仓 `config.json` 顶层的 `name` FongMi 不读（源码 `VodConfig.parseConfig` 只认
logo/assrt/notice/danmaku），订阅名是本地添加时写入数据库的，所以只能靠多仓的
`urls[].name` 携带。

生成条件是 `publish.publicBaseUrl` 非空，**填你自己的域名**（示例文件里故意留空，
避免新机器生成指向别人服务器的地址）：

```json
"publish": { "publicBaseUrl": "https://你的域名", ... }
```

**已装机器的日常更新**（`git pull` 只更新代码，菜单命令是安装时的副本，要一起刷新）：

```bash
cd /opt/tvbox && git pull && install -m 755 deploy/tvbox /usr/local/bin/tvbox
```

### 2. Windows 免安装包（双击就能跑）

到 [Releases](https://github.com/aucrazy-p/tvbox-src/releases) 下载 `tvbox-src-windows-v<版本>.zip`：

1. 解压到任意目录（路径建议不含中文）
2. 双击 `run.bat`
3. 窗口里逐步显示抓取/探测/评分进度（通常 5-10 分钟）
4. 完成后产物在 `out\latest\config.json`，FongMi 配置地址填它的完整路径

包内自带 Node v22 运行时，不依赖机器已装任何东西；`runtime.json` 无任何账号密钥。

### 3. 本地手动跑（已有 Node 18+）

```bash
git clone https://github.com/aucrazy-p/tvbox-src.git
cd tvbox-src
cp runtime.example.json runtime.json   # 按需改发布段
node daily.mjs --config runtime.json   # 完整流程并发布
node daily.mjs --dry-run               # 只抓取与统计，不写产物、不发布
node daily.mjs --verbose               # 打印每个站点探测明细
node daily.mjs --help                  # 帮助
```

## 配置说明（runtime.json）

| 段 | 关键字段 | 说明 |
|---|---|---|
| `source` | `extraUrls` / `retries` / `lastGoodDir` | 额外配置源、瞬态错重试次数、上次成功缓存目录 |
| `output` | `topN` / `maxTtfbMs` / `keepRuns` / `configName` | 主榜条数（66）、接口超时、历史目录保留数、多仓显示名 |
| `probe` | `concurrency` / `timeoutMs` | 探测并发与超时 |
| `play` | `minMbps` / `deepProbeN` / `deepBudgetMs` / `concurrency` / `requirePlayable` / `totalMs` | 吞吐硬淘汰线（0.8）、深探上限（0=探够 topN 即停）、深探时间预算（15 分钟）、站间并发（6）、无播放证据不进榜、单站取流总预算（0=按端点数自动推导） |
| `play.ffprobe` | `enabled` / `path` / `timeoutMs` / `maxBytes` | 清晰度 B 兜底；没装 ffprobe 自动降级为只读 RESOLUTION |
| `featured` | `enabled` / `api` / `jar` | 豆瓣综合首页（`csp_Douban` 第三方 jar，md5 已钉死）；插在 `sites[0]` 当默认首页，不计入 topN，可一键关 |
| `source.githubBlue` | `enabled` / `url` / `api` | 每天从 qist/tvbox 的 `jsm.json` 提取 `csp_YunDuo` 蓝光源；抓不到用内置兜底常量，固定插在 `sites[1]`，不参与测速淘汰 |
| `source.subscriptionList` | `enabled` / `url` / `excludeNames` | 每天抓 123.txt 源清单（`{urls:[{name,url}]}`），按 name 精确剔除后外挂到 `mrbone.json`；失败用 last-good 缓存，再失败则 mrbone 只含我们的仓 |
| `asset` | `timeoutMs` / `retries` | 豆瓣 jar 与蓝光源 spider.jar 的抓取超时、重试次数；下载后校验 md5，失败保留远程 URL 并告警 |
| `filter` | `blockedHosts` / `suspiciousWarnOnly` | 主机黑名单、可疑扫描只标不删 |
| `publish` | `publicBaseUrl` / `local` / `sftp` / `ftp` | 多仓地址前缀、本机 web 目录、SFTP、FTP |

产物：`out/<时间戳>/config.json + mrbone.json + report.md + sources.txt`，`out/latest` 是最新一次的入口。
`mrbone.json` 是多仓订阅：第一仓永远是 `Mr.Bone`（指向本轮 config.json，经过测速），后面跟进 `source.subscriptionList` 采集的外部源（不测速）。**必须填 `publish.publicBaseUrl` 才会生成 mrbone.json**，为空则整个文件不产出。
顶层 `generatedAt` 是本轮生成时间（北京时间，带 `+08:00`），只给人看——日期停在前几天就说明每日更新断了；FongMi 只读 `urls`，忽略该字段。
豆瓣首页与蓝光源动态共用同一份 `./spider.jar;md5;...`（与潇洒同源，md5 每天跟着上游走）：jar 校验通过后随配置发布在根目录；仅当蓝光源关闭或 jar 本地化失败时，豆瓣才回退到独立的 `./pandaQ261201.png;md5;...`。
**相对路径只对通过订阅 URL 导入的客户端生效**；把 `config.json` 当本地文件导入时，jar 找不到，对应站点会失效。

`report.md` 的「清晰度」列取 `RESOLUTION` 或 ffprobe 的高度；未测到写「未知」。
「未凑满 topN 缺口」> 0 说明本次验证通过的站不足 66 个，程序不会用未验证站补位。

## 开发与测试

```bash
node --test tests/*.test.mjs     # 全量测试
node pack/windows/build.mjs --node <node.exe路径>   # 本地组装 Windows 包
```

Windows 包由 GitHub Actions 手动构建（Actions → Windows Portable Package → Run workflow），
产物自动挂到 Release。CI 只接受手动触发，无任何自动构建。

## 免责声明

本项目仅聚合互联网上**公开**的配置源并做连通性/测速分析，不存储、不传播任何影视内容；
生成的 `config.json` 只包含站点接口地址。请遵守所在地法律法规，支持的站点与内容版权归原站所有。
