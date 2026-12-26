# Wallet 桌面版（Wails v2）

Windows 桌面记账应用：Go + 系统 WebView2 壳，前端为无构建的原生 HTML/JS 模块。
当前版本 **1.0.5**。运行需要 Windows WebView2 Runtime，实际内存应统计原生壳与 WebView2 子进程。

## 使用

- 首页显示本月预算、今日、本周、本月和今年支出。输入关键词或起止日期后可继续按类别、子类别筛选。每页显示 20 笔，批量全选覆盖当前筛选结果的所有页。删除后可在短时提示里撤销。
- 新增后仍在记一笔，便于连续输入。报表的表格、柱图或饼图都可进入类别，再点子类别展开日期、备注和金额，点击明细可编辑，保存或取消后回到原页面。
- 周、月、年和总报的分类合计统一按分累加。趋势显示近 8 周、12 月或 5 年及今年的类别占比。可在趋势页设置月预算。
- 导入只读取源文件，按 ID 跳过重复项并报告无效行。要建立文件同步，请明确点击“选择同步文件”。之后通过“同步”手动写盘，未同步时关闭窗口会提示同步、直接退出或取消。直接退出保留本地数据，CSV 保持上次同步内容。
- 外部文件的时间戳或大小发生变化、旧版首次同步尚无版本标识时，应用会让你确认覆盖。常见修改可据此发现，不能检测保留时间戳和大小的修改。若有外部编辑，请先另存备份。使用同目录临时文件完成写入和刷新后才替换原文件。
- 存储写满时本次修改不会应用。发现损坏内容时，尝试将原文另存到带时间戳的本地备份键，保留原键并禁止覆盖，避免空账本写回同步文件。

## 目录结构

```
desktop/
├── main.go                  Go 壳：窗口 + 原生对话框/文件读写绑定
├── wails.json               Wails 配置（无前端构建步骤）
├── go.mod
├── frontend/dist/           前端静态资源（Wails 直接内嵌）
│   ├── index.html
│   ├── css/                 style.css（含桌面补充样式）、variables.css
│   └── js/
│       ├── vendor/          vue / dayjs(+插件+locale) / echarts（随 EXE 内嵌）
│       ├── domain/          纯函数领域层：periods.js / csv.js / aggregate.js
│       ├── storage.js       存储适配器（localStorage + 桌面文件桥）
│       ├── charts.js        ECharts option 工厂 + 图表管理器
│       ├── boot.js          dayjs 初始化（zh-cn，weekStart:1）
│       └── app.js           Vue 应用主体
├── build/
│   ├── appicon.png          应用图标源图
│   ├── gen_icon.py          图标生成脚本（Pillow）
│   ├── windows/icon.ico
│   └── bin/Wallet.exe       构建产物（已 gitignore）
└── tests/test-domain.js     领域层金样例测试（node 直跑）
```

## 构建与运行

依赖：Go ≥ 1.25.0、Wails CLI v2（`go install github.com/wailsapp/wails/v2/cmd/wails@v2.15.0`）。
Windows 首次构建会自动下载依赖；无需 Node/管理员权限。

```bash
cd desktop
wails build          # 产物: build/bin/Wallet.exe
wails dev            # 开发模式（热加载）
node tests/test-domain.js   # 领域层和存储回归（需 Node）
go test ./...               # 原生文件桥及退出拦截
```

发布：各版本安装包（`Wallet.exe` + `SHA256SUMS.txt`）发布在
[GitHub Releases](https://github.com/bei-li16/wallet/releases)，tag 为 `v1.0.x`；
发布目录 `release/`、安装包、EXE 和校验文件均不进入 Git；全部发布附件只上传 GitHub Releases。本地仅保留桌面版最新发布包，构建产生的重复 EXE 可在校验一致后清理。

## 数据与迁移

- 主存储：localStorage（`wallet_expenses` / `wallet_subcategories` / `wallet_budget`，
  保留旧版 schema、同步路径、上次同步时间和修订号，新增文件版本标识 `wallet_csv_version`）。
  WebView2 默认配置目录由 Wails 使用 `%APPDATA%\可执行文件名` 构造。升级请保留文件名 `Wallet.exe` 和同一个 Windows 用户，避免打开不同的本地账本。
- 迁移前先导出 CSV。支持 UTF-8、BOM、CRLF、引号转义、字段内换行、原 8 列及省略尾部时间戳的旧格式。单次原生文件读写上限为 50 MiB，本地持久化受 WebView2 的 localStorage 配额限制。
- 回退时先备份并核对 CSV。旧版对多行备注支持有限，避免在旧版重复导入这类文件。

## 浏览器降级模式

`frontend/dist` 也可直接静态托管（如 `python -m http.server`）在浏览器打开：
此时原生对话框不可用，导入/导出自动降级为文件选择 + 下载，其余功能不变。
