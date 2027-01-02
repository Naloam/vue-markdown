# Typora 风格 Markdown 编辑器

一个基于 Vue3 + Electron 的 Typora 风格 Markdown 编辑器，支持实时预览、格式化工具栏、菜单栏、主题切换、代码高亮、数学公式等功能，可打包为 Windows 桌面应用。

## 主要特性

- **Typora 风格菜单栏**：包含文件、编辑、段落、格式、视图、主题、帮助等常用菜单。
- **格式化工具栏**：一键加粗、斜体、下划线、删除线、代码块、引用、列表、表格等。
- **实时预览**：左侧编辑，右侧实时渲染 Markdown。
- **查找/替换**：Ctrl/Cmd+F 查找源码文字，Ctrl/Cmd+H 替换；大小写敏感、按字面匹配，可循环查找、替换当前或全部（支持撤销）。
- **主题切换**：支持明亮、暗黑、蓝色等主题，支持代码高亮风格切换。
- **代码高亮**：支持多种主流编程语言的高亮显示。
- **数学公式**：支持 LaTeX 语法的数学公式渲染。
- **多语言支持**：可切换界面语言。
- **表格风格**：支持自定义表格风格（普通/斑马/无边框）。
- **分组/分块**：支持插入分组块，便于结构化文档。
- **导出/保存**：保存下载时沿用当前打开文件的名称（新建默认 文档.md），窗口标题显示文件名及未保存标记；通过系统打印对话框导出 PDF。下载请求不等于保存完成，不自动清除修改标记。

## 快速开始

### 1. 安装依赖

建议使用 Node.js 24（Electron 45 需要 Node.js ≥ 22.12）。

```sh
npm ci
```

### 2. 本地开发

```sh
npm run dev
```

浏览器访问 [http://localhost:5173](http://localhost:5173)

### 3. 打包前端

```sh
npm run build
```

### 4. Electron 桌面预览

```sh
npm run build
npm run electron:dev
```

### 5. 打包为 Windows 应用

```sh
npm run electron:build
```

打包结果在 `dist_electron/` 目录下。

## 安全与兼容性

- 导入的 Markdown 视为不可信输入。预览先过滤 HTML，保留常见格式、禁用的任务列表复选框、表格及 MathML 数学公式；不保留脚本、事件属性、自定义行内 CSS、SVG 或本地文件图片。HTTP(S) 图片及常见栅格 data 图片仍可显示，远程图片会发出网络请求。
- Electron 中关闭 Node 集成，启用上下文隔离、沙箱及 Web 安全，阻止文档打开新窗口和导航到外部页面；链接可复制到浏览器打开。
- PDF 导出直接打印经过过滤的预览，避免重新把原始文档写入另一个窗口。

## 测试

```sh
npm run build
npx playwright install chromium
npm test
npm run test:desktop
```

最后一项需要已安装 Electron 且存在桌面环境。CI 分别验证浏览器预览和 Windows Electron/PDF/安装包构建，不发布安装包。

## 目录结构

```text
Markdown/
  ├─ electron/           # Electron 主进程
  ├─ public/             # 静态资源
  ├─ src/                # Vue3 源码
  │    ├─ components/    # 组件
  │    ├─ assets/        # 图片等
  │    └─ main.ts        # 入口
  ├─ index.html          # 入口 HTML
  ├─ package.json        # 项目配置
  └─ ...
```

## 主要依赖

- [Vue 3](https://vuejs.org/)
- [Vite](https://vitejs.dev/)
- [Electron](https://www.electronjs.org/)
- [marked](https://marked.js.org/)
- [highlight.js](https://highlightjs.org/)
- [katex](https://katex.org/)
- [DOMPurify](https://github.com/cure53/DOMPurify)

## 贡献与许可

欢迎 PR 和 Issue！

MIT License

### 文档修改保护

打开文件或新建空文档后，只要内容与该初始版本不同，新建、打开其他文件、刷新或关闭窗口时会提醒可能尚未保存（桌面端默认继续编辑）。浏览器的保存功能是下载文件，无法确认下载是否成功或被取消，因此点击保存后提醒仍会保留；确认实际文件已经保存后可选择离开。该保护不能代替自动保存，也无法保证系统强制退出或崩溃时恢复内容。

每次确认打开文件或新建文档都会开始独立的撤销/重做历史，避免撤销时恢复上一个文档的内容；取消打开或新建不会清除当前文档的历史。

编辑器内部统一使用 LF 换行。打开文件后未修改（包括撤销回初始内容）时，下载保留原始解码文本的换行；编辑后，统一 CRLF 或 CR 的文档仍使用原有换行，混合换行及新文档使用 LF。此行为仅针对换行，不保证保留原文件编码或 BOM。
