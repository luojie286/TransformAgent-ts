# TransformAgent

Windows 11 x64 屏幕翻译工具。默认按 `Ctrl+Alt+Shift+Y`，在光标所在的显示器上框选文字。浮窗贴近选区，同时显示原文和流式中文译文。框选英文长文时，OCR 会合并有明显连续性的折行，并用空行保留间距明显的段落边界。

右键托盘图标，打开 **快捷键设置** 即可修改，例如 `Ctrl+Shift+S`。用 `+` 分隔按键。支持 `Ctrl`、`Alt`、`Shift`、`Win`，以及字母、数字、`F1` 到 `F12`、`Space`、`Tab`、`Enter`。新的单普通键组合被 Windows 拒绝时，原快捷键继续可用。也可通过托盘菜单直接开始框选。

复制文字后，右键托盘图标，选择 **翻译剪贴板文字**。应用只在点击该菜单时读取当前剪贴板的纯文本，保留原有缩进与段落，并在光标附近显示双语浮窗。每次最多 6000 个 Unicode 码点，Windows 的 CRLF 换行计作一个。长文本会获得更大的浮窗和更长的生成时间。

复制图片后，选择托盘中的 **翻译剪贴板图片**。应用在本机识别剪贴板中的 PNG 图片，双语浮窗显示识别结果和译文。每张图片最多 16 MiB、1600 万像素，翻译服务只接收识别出的文字。

浮窗完成翻译后，可选择 **复制译文** 或 **复制双语**。双语文本按「原文、空行、译文」的顺序复制到剪贴板，保留两部分原有的换行。

托盘中的 **翻译 SRT 字幕** 可打开不超过 1 MiB 的 UTF-8 SRT 文件，并保存为新的双语字幕。原编号和时间轴会保留，每段先显示原文再显示译文。模型仅接收字幕文字和用于对齐的编号。字幕翻译可取消，使用 DeepSeek 或兼容 JSON 输出的聊天模型。

运行 `npm run test:subtitles` 可用合成字幕和本地模拟接口验证桌面双语导出、失败处理与取消。

## Chrome 和 Edge 网页翻译

需要 Chrome 或 Edge 140 及以上版本，以限制内容脚本访问扩展存储中的密钥。

1. 执行 `npm ci` 和 `npm run build:browser`。
2. 在 Chrome 的 `chrome://extensions` 或 Edge 的 `edge://extensions` 打开开发者模式，选择 **加载已解压的扩展程序**，打开 `dist/browser-extension`。
3. 打开一篇外文网页，点击工具栏的 **TransformAgent 网页翻译**。首次使用时，在打开的设置页保存 DeepSeek API 密钥，然后回到原网页再次点击扩展图标。
4. 阅读时，视口附近的正文会逐段显示译文。滚动或加载新内容后，扩展继续翻译。再次点击图标即可恢复原文。段落翻译失败时可就地重试。

右键扩展图标打开「选项」，在「目标语种」中选择简体中文、繁體中文、English、日本語或 한국어，默认是简体中文。选择会在下一次开启整页或划词翻译时生效。调整语种时，API 密钥栏可留空。

整页翻译会跳过已符合目标语种的段落。英文目标会在浏览器本地检查未标注语种或标作英语的拉丁文字段落。对于已有英语标记的段落，本地可靠识别为其他语种时才送译。繁简转换以网页的 `lang` 标签为准。未标注繁简的汉字正文在简体目标下被跳过，选择繁体时会送译。

同一网页文档内，重复段落共用一次翻译请求。重新开启整页翻译或再次翻译同一选区时，可以复用当前目标语种的译文。通过浏览器前进或后退恢复缓存中的文档时，已开启的网页翻译会一并恢复。译文只保留在当前文档的扩展内存中，重新加载文档会清空缓存。

使用划词翻译时，先在网页主文档中选中文字，再点击扩展图标。选区旁会显示原文和译文，可以按 `Esc` 或点击窗口外关闭。整页翻译开启时，点击图标会先关闭整页翻译。扩展会在本地拦截文本输入控件、下拉选择控件、可编辑区域和嵌入页面中的选区。

复选框旁的正文和网页组件中的只读文字也可划词翻译。选区跨入可编辑控件时，扩展会提示该选区无法划词翻译。

浏览器中的翻译快捷键与扩展图标执行同一操作。建议键是 `Ctrl+Shift+Y`，macOS 上为 `Command+Shift+Y`。扩展选项页会显示当前绑定，选择「管理快捷键」可在浏览器中调整。

扩展使用 DeepSeek 官方接口和 `deepseek-flash`。密钥保存在当前浏览器的扩展设置中，网页正文在点击开启后按段发送给 DeepSeek。首版支持普通 HTTP(S) 页面的主文档。

浏览器集成测试需要先执行 `npx playwright install chromium --no-shell`，再运行 `npm run test:browser`。测试使用合成网页和模拟翻译响应。

## 技术栈

TypeScript 复刻自 Python/PySide6 版本，行为与界面保持一致：

- **Electron + TypeScript**：托盘、框选覆盖层、翻译浮窗与设置窗口。
- **ppu-paddle-ocr + onnxruntime-node**：本地 PP-OCRv5 OCR（与 Python 版相同的 ModelScope 模型，识别词典内嵌在 ONNX 元数据中）。识别在独立 worker 线程运行。
- **koffi**：Windows Credential Manager（与 python-keyring 存储布局互通）、`WH_KEYBOARD_LL` 低级键盘钩子（支持 `Alt+A+S` 这类多普通键组合）、光标与 DWM 调用。
- **Electron `net.fetch`**：桌面翻译沿用系统网络与代理设置，接收 DeepSeek/Qwen-MT 的 SSE 流式回复。

如果系统配置了受信任的 HTTPS 检查代理，代理可以读取经由它解密的 API 密钥和待译文字。

## 开发与运行

需要 Node.js 24 或更高版本。OCR 模型下载后在本机运行，只有识别得到的文字会发送给翻译 API。

```powershell
npm install
npm run prepare-models
npm start
```

默认使用 DeepSeek 官方 Chat Completions 接口和 `deepseek-flash`，关闭思考并流式输出。设置 Windows 环境变量 `DEEPSEEK_API_KEY` 即可使用。也可以通过托盘的**设置**指定端点和模型。通过设置输入的密钥保存在 Windows 凭据管理器中。

## 运行测试

GitHub 的 Windows CI 会在针对 `main` 的 PR 及推送 `main` 时运行，覆盖类型检查、桌面构建、带校验和的 OCR 模型准备、Vitest 与 OCR fixture，以及使用本地翻译模拟的 headless Chromium 测试。

```powershell
npm test
```

测试包含翻译请求与 SSE 流解析、快捷键解析与组合键状态机、DPI 裁剪与浮窗几何、设置与凭据（真实 Windows 凭据管理器回路），以及使用 `tests/fixtures` 中固定合成图像的真实 OCR 验收。测试需要本机已按上文准备 OCR 模型。

执行 `npm run test:network` 可用本地模拟服务验证桌面端的 SSE、重定向、Cookie 隔离和取消请求。

在解锁的 Windows 桌面运行 `npm run test:clipboard`，可用合成剪贴板输入和本地模拟服务验证托盘入口、浮窗与翻译请求。

准备 OCR 模型后运行 `npm run test:clipboard-image`，可用合成图片验证托盘入口、本地 OCR 和翻译请求。

## 打包

```powershell
npm run dist
```

发布和启动时请保留 `dist/win-unpacked` 下的完整目录。入口为 `TransformAgent.exe`。
