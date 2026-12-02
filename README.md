# tvbox-src

聚合互联网公开的 TVBox 配置源，提取其中的站点（csp / 采集站），对站点做**真实测速**
（接口连通 → m3u8 分片吞吐），并按「播放速度 + 更新速度」综合评分输出 **Top 66 站点**
的 `config.json`，供 [FongMi TV](https://github.com/FongMi/TV) 直接订阅。

- 单文件 `daily.mjs`，**零第三方依赖**，Node 18+ 即可运行
- 连通性 ≠ 播放性：排名依据真实 m3u8 分片吞吐（低于 0.8 Mbps 硬淘汰），不是接口响应快慢
- 热度对照豆瓣热播榜，完结老片不计时效分
- A/B 主机安全：`filter.blockedHosts` 硬过滤 + 可疑特征只标不删
- 214+ 测试全绿，纯函数分层（抓取/解码/探测/播放/评分/过滤/发布）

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
| `tvbox run` | 立即跑一次，生成 config.json |
| `tvbox paths` | 查看 JSON 完整路径 |
| `tvbox logs` | 查看日志 |
| `tvbox config` | 编辑 runtime.json |
| `tvbox publish` | 手动重新发布 |
| `tvbox test` | 自检 |
| `tvbox uninstall` | 卸载 |

典型流程：装完 → `tvbox config` 填发布目录（1Panel 网站根目录）→ `tvbox run` →
FongMi 配置地址填 `https://<你的域名>/config.json`。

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
| `output` | `topN` / `maxTtfbMs` / `keepRuns` | 主榜条数（66）、接口超时、历史目录保留数 |
| `probe` | `concurrency` / `timeoutMs` | 探测并发与超时 |
| `play` | `minMbps` / `deepProbeN` | 播放测速硬淘汰线（0.8 Mbps）、深度探测站点数 |
| `filter` | `blockedHosts` / `suspiciousWarnOnly` | 主机黑名单、可疑扫描只标不删 |
| `publish` | `local` / `sftp` | 发布到本机 web 目录 / SFTP（密钥字段绝不入库） |

产物：`out/<时间戳>/config.json + report.md + sources.txt`，`out/latest` 是最新一次的入口。

## 开发与测试

```bash
node --test tests/*.test.mjs     # 全量测试（231+ 用例）
node pack/windows/build.mjs --node <node.exe路径>   # 本地组装 Windows 包
```

Windows 包由 GitHub Actions 手动构建（Actions → Windows Portable Package → Run workflow），
产物自动挂到 Release。CI 只接受手动触发，无任何自动构建。

## 免责声明

本项目仅聚合互联网上**公开**的配置源并做连通性/测速分析，不存储、不传播任何影视内容；
生成的 `config.json` 只包含站点接口地址。请遵守所在地法律法规，支持的站点与内容版权归原站所有。
