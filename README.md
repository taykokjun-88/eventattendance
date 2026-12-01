# Event Attendance Dashboard · 活动快速签到台

一款专为活动现场 Registration 工作人员打造的网页版快速点名 / 签到 Dashboard，支持 **Supabase 多人实时同步**，零构建步骤，直接部署到 **Vercel**。

## 核心功能

- **极速点名与一键撤销**：实时模糊搜索（姓名、公司、手机号、票号、座位号），大按钮一键签到/撤销，带 5 秒撤销浮窗与可选提示音。
- **多人实时同步（Supabase Realtime）**：多位工作人员用手机、iPad、电脑同时在多个入口点名时，签到状态自动毫秒级同步，并记录每条签到的**操作人员/通道名**与时间。
- **CSV / Excel 批量导入与导出**：支持拖拽导入 `.xlsx` / `.xls` / `.csv`（自动匹配中英文表头），内置模板下载，支持一键导出完整的 Excel / CSV 签到报告。
- **现场临时报名（Walk-in）**：快捷键 `N` 或点击“现场报名”，支持保存并立即签到。
- **智能筛选与实时统计**：顶部实时展示总人数、已签到、未签到、总签到率及各分组进度；支持按状态与分组/票种一键筛选。
- **开箱即用演示模式**：未配置 Supabase 前自动以本地演示模式运行（支持同浏览器多标签页同步），方便随时体验。

---

## 3 分钟部署到 Vercel + Supabase

### 第 1 步：创建 Supabase 数据库表

1. 登录 [Supabase](https://supabase.com/) 并新建一个免费项目。
2. 打开左侧 **SQL Editor** -> **New query**。
3. 复制项目内 `supabase/schema.sql` 的全部内容粘贴进去，点击 **Run** 执行。
4. 打开左侧 **Project Settings -> API**，记录下：
   - **Project URL**（`https://xxxx.supabase.co`）
   - **anon public** Key

### 第 2 步：部署到 Vercel

1. 将本文件夹推送到 GitHub（或直接用 Vercel CLI / 导入仓库）。
2. 在 Vercel 导入该项目：
   - **Framework Preset** 选择 `Other`（纯静态 + Serverless API，无需 build command）。
3. 在 Vercel 项目的 **Settings -> Environment Variables** 中添加：
   - `SUPABASE_URL` = 你的 Project URL
   - `SUPABASE_ANON_KEY` = 你的 anon public Key
   - （可选）`EVENT_NAME` = 你的活动名称
4. 点击 **Deploy**！

> 提示：你也可以不配置环境变量，部署后直接在网页右上角点击 **「本地演示模式」** 或 **设置图标**，手动粘贴 URL 和 Anon Key 即可连上 Supabase。

---

## 本地运行预览

无需安装 Node.js，在项目目录直接运行：

```bash
python -m http.server 8080
```

然后在浏览器打开 `http://localhost:8080` 即可使用。
