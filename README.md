# 🎙️ Local TTS Studio

> 准实时中文声音克隆 TTS · 纯 CPU · 全离线 · 单文件模型 104MB
>
> English short: A near-real-time, fully offline Chinese zero-shot voice-cloning TTS studio that runs on an integrated-GPU laptop with 16GB RAM — no discrete GPU needed.

## 这是什么

一个跑在**普通轻薄本**（无独显、16GB 共享内存）上的本地文字转语音工具：

- **准实时生成**：4 步推理生成 8 秒语音约需 10 秒；2 步档位 RTF≈0.8，比实时还快
- **零样本声音克隆**：丢进 1~30 秒任意参考音频（MP3/M4A/WAV…），自动语音识别转写，即刻获得该音色
- **全离线**：合成过程不联网，不上传任何数据
- **图形界面**：双击 `TTS_Studio.bat` 即用——音色卡片、音质档位、倍速、试听、导出 WAV

## 原理与选型

解码速度受内存带宽硬约束（RTF ≈ 带宽 ÷ 每token读取量）。本机实测五种方案后选定 **[ZipVoice](https://github.com/k2-fsa/ZipVoice) 蒸馏 INT8**——流匹配蒸馏架构将推理压缩到 2~8 步，是唯一在纯 CPU 上达到准实时的中文克隆方案：

| 引擎（本机实测） | RTF | 克隆 | 结论 |
|---|---|---|---|
| **ZipVoice 蒸馏 INT8** | **0.6~3.2** | ✅ | ✅ 采用 |
| Audio8 0.6B (ONNX INT4) | 4.3~9.5 | ✅ | 质量档，速度无优势 |
| VoxCPM 0.5B | 8.0~15.6 | ✅ | 同上 |
| CosyVoice2 (ONNX 社区版) | — | ✅ | 组件不完整，无法独立运行 |
| Fish S1-mini | — | ✅ | 门控 + tokenizer 不兼容 |

性能数据（i5-1130G7 / 16GB LPDDR4x / 纯 CPU）：

| 步数 | 8秒音频生成耗时 | RTF |
|---|---|---|
| 2 | ~7s | **0.8** |
| 4（默认） | ~10s | 1.3 |
| 8 | ~25s | 3.2 |

## 快速开始（Windows）

```bat
git clone https://github.com/SKL-666666/local-tts-studio.git
cd local-tts-studio
pip install sherpa-onnx numpy soundfile av
download_models.bat      :: 下载模型（~390MB，一次即可）
TTS_Studio.bat           :: 启动，浏览器自动打开 http://127.0.0.1:8488
```

> 国内网络可在 `download_models.bat` 顶部设置镜像前缀，如 `set MIRROR=https://gh-proxy.com/`

## 使用

- **选音色**：预置太乙真人 / 商界精英 / 沉稳男声 / 元气女声
- **加音色**：页面底部拖入 1~30 秒参考音频 → 填名字 → 秒级注册（文本可留空自动识别）
- **调音质**：2/4/6/8 步胶囊切换
- **调语速**：0.7~1.3×，原生变速不改音高
- **导出**：试听满意后一键导出 WAV

## 目录结构

```
TTS_Studio.bat        启动脚本（UTF-8 模式 + 日志重定向）
download_models.bat   模型下载脚本
app/                  服务端(任务号+轮询架构) + 网页 + 音色清单
stdref/               预置音色参考音频
zipvoice/             模型权重（download_models.bat 下载）
asr/                  SenseVoice 识别模型（同上）
```

服务为任务号 + 轮询架构：所有 HTTP 请求 <1 秒，生成在后台线程完成，页面可最小化或关闭，重开 `http://127.0.0.1:8488` 仍可取回结果。

## 许可与致谢

- 本仓库代码：MIT
- [ZipVoice](https://github.com/k2-fsa/ZipVoice) / [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)：Apache-2.0（模型权重同）
- 预置参考音频出处：太乙真人片段来自 [F5-TTS](https://github.com/SWivid/F5-TTS) 官方示例；商界精英片段来自 ZipVoice 官方示例；沉稳男声 / 元气女声来自 [CosyVoice](https://github.com/FunAudioLLM/CosyVoice) 官方示例

## ⚠️ 免责声明

声音克隆技术请仅用于**已获本人同意**的声音，且在合成内容中明确标注为 AI 生成。禁止用于冒充他人、欺诈或任何违法用途。预置音色仅供个人研究与学习使用。
