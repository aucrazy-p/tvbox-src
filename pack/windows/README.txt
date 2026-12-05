tvbox-src Windows 免安装版 v1.0.0
==================================

这是什么
  抓取互联网公开 TVBox 配置源，提取站点并真实测速，
  生成一份按播放速度和更新速度排序的 Top 66 config.json。
  只收录「真的测到播放速率」的站，验证不足 66 个就少收，不凑数。
  本包自带 Node 运行时和固定线路解码文件，不需要安装任何东西。

怎么用
  1. 解压本 zip 到任意目录（路径建议不含中文）
  2. 双击 run.bat
  3. 等窗口里的步骤跑完（通常 10-20 分钟，取决于网络；深探数量由 runtime.json 的 play.deepProbeN 决定，0 表示不限）
  4. 完成后窗口会显示产物路径

产物在哪
  out\latest\config.json   ← FongMi 的配置地址填这个文件的完整路径
  out\latest\report.md     ← 测速、清晰度、热片、评分明细报告
  out\<时间戳>\            ← 每次运行的独立历史目录（保留最近 30 次）

说明
  本包不含 ffmpeg，清晰度只读 HLS 的 RESOLUTION 标签；
  需要 ffprobe 兜底时，装好 ffmpeg 并把 runtime.json 的 play.ffprobe.enabled 设为 true。

常见问题
  - 窗口一闪而过：说明没通过环境检查，重新下载完整的 zip
  - 运行失败：看窗口里的日志，多为网络超时，关窗重试即可
  - 想换配置源：用记事本编辑 runtime.json 的 source 段
  - 想重新跑：再双击一次 run.bat

安全说明
  runtime.json 里没有任何账号、密码、密钥；
  本工具只读取公开网页并写本地文件，不做任何发布或上传。
