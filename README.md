# TransformAgent

Windows 11 x64 屏幕翻译工具。默认按 `Ctrl+Alt+Shift+Y`，在光标所在的显示器上框选文字。浮窗贴近选区，同时显示原文和流式中文译文。框选英文长文时，OCR 会合并有明显连续性的折行，并用空行保留间距明显的段落边界。

右键托盘图标，打开 **快捷键设置** 即可修改，例如 `Ctrl+Shift+S`。用 `+` 分隔按键。支持 `Ctrl`、`Alt`、`Shift`、`Win`，以及字母、数字、`F1` 到 `F12`、`Space`、`Tab`、`Enter`。新的单普通键组合被 Windows 拒绝时，原快捷键继续可用。也可通过托盘菜单直接开始框选。

## 技术栈

TypeScript 复刻自 Python/PySide6 版本，行为与界面保持一致：

- **Electron + TypeScript**：托盘、框选覆盖层、翻译浮窗与设置窗口。
- **ppu-paddle-ocr + onnxruntime-node**：本地 PP-OCRv5 OCR（与 Python 版相同的 ModelScope 模型，识别词典内嵌在 ONNX 元数据中）。识别在独立 worker 线程运行。
- **koffi**：Windows Credential Manager（与 python-keyring 存储布局互通）、`WH_KEYBOARD_LL` 低级键盘钩子（支持 `Alt+A+S` 这类多普通键组合）、光标与 DWM 调用。
- **Node fetch**：DeepSeek/Qwen-MT Chat Completions SSE 流式请求。

## 开发与运行

需要 Node.js 24 或更高版本。OCR 模型下载后在本机运行，只有识别得到的文字会发送给翻译 API。

```powershell
npm install
npm run prepare-models
npm start
```

默认使用 DeepSeek 官方 Chat Completions 接口和 `deepseek-flash`，关闭思考并流式输出。设置 Windows 环境变量 `DEEPSEEK_API_KEY` 即可使用。也可以通过托盘的**设置**指定端点和模型。通过设置输入的密钥保存在 Windows 凭据管理器中。

## 运行测试

```powershell
npm test
```

测试包含翻译请求与 SSE 流解析、快捷键解析与组合键状态机、DPI 裁剪与浮窗几何、设置与凭据（真实 Windows 凭据管理器回路），以及使用 `tests/fixtures` 中固定合成图像的真实 OCR 验收。测试需要本机已按上文准备 OCR 模型。

## 打包

```powershell
npm run dist
```

发布和启动时请保留 `dist/win-unpacked` 下的完整目录。入口为 `TransformAgent.exe`。
