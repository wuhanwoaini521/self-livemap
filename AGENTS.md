# Repository Guidelines

## 项目结构

仓库由 `api/`（FastAPI 服务、规则与 `api/tests/`）和 `web/`（React、TypeScript、Vite 前端）组成；产品范围和后续阶段见 [`DESIGN.md`](DESIGN.md)。仅在实现功能时增加模块，并同步更新 README。

## 开发与运行

在两个终端分别运行：

- `cd api; uv run uvicorn app.main:app --reload --env-file .env`：启动本地 API（先将 `.env.example` 复制为 `.env`）。
- `cd web; pnpm dev`：启动 Vite 前端，`/api` 代理到本地 API。

使用 `cd api; uv run pytest` 运行后端测试，`cd web; pnpm build` 构建前端，`cd web; pnpm verify:browser` 运行浏览器验收。README 记录安装步骤、端口和演示模式。

## 编码约定

后端使用 Python 3.13 与 `uv`；前端使用 React 和 TypeScript，包管理器为 `pnpm`。遵循各子项目配置的格式化工具；Python 函数和变量使用 `snake_case`，TypeScript 组件使用 `PascalCase`。判定规则应由后端纯函数实现；缺失证据保留为 `null`，不得补成零或用演示数据冒充实测结果。

## 测试

后端测试放入 `api/tests/`，按行为命名，例如 `test_threshold_includes_equal_limit`。覆盖秒级阈值、证据不足、A/B 交换和改条件不重新取证。浏览器验收使用锁定版本 Playwright 1.62，检查条件交互、路线详情及桌面/手机布局。

## 提交与 Pull Request

Git 历史目前只有 `first commit`，不足以判断既有提交规范。后续提交使用简短、明确的祈使语句，可采用 `feat: add demo comparison`、`fix: reject stale route results`。PR 描述变更、验证步骤及配置影响；界面改动附截图，涉及 API 的改动列出请求与响应变化。

## 安全与配置

默认使用 `DATA_MODE=demo`。高德和模型密钥仅放在后端环境变量，不提交密钥、真实住址或坐标；日志和演示素材使用合成数据。切换实测模式前，确认结果标注、调用额度与上游失败状态均清楚可见。
