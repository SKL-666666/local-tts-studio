# 街景地理定位 Model 版

> 目录英文名：`streetview-geolocation-model`  
> 整理日期：2026-12-18  
> 姊妹项目：`../streetview-geolocation-dsh-plugin/`（街景地理定位 DSH 插件版）

本目录保存已有的街景地理定位模型与实际可运行的产品：模型检索后端、网页前端、浏览器侧边栏插件、独立实验、评测数据和历史发行包。

> 当前状态：`app/` 中已有可运行的本地网页版与浏览器插件。面向 DeepSeek Harness 的 DSH 插件属于另一个目录，目前尚未进入实现阶段。

## 目录

```text
streetview-geolocation-model/
├─ README.md
├─ app/
│  └─ street-geolocator-streetclip/      当前可运行主线（FastAPI + Vue3 + 浏览器插件）
├─ research/
│  ├─ geo-dinov2-lab/                    纯检索/自进化实验，独立 Git 仓库
│  └─ benchmarks/                        模型横评、测试集、脚本与权重（原 bench_compare）
├─ releases/
│  ├─ v1.0.0/                            Windows 分卷发行包及说明
│  └─ browser-extension/                 侧边栏插件 v11 压缩包
└─ archive/                              旧版本、早期文档与评测等历史资料（原 _archive）
```

DSH 插件的认知架构、工具检索与数据源设计文档在姊妹目录：
`../streetview-geolocation-dsh-plugin/docs/`。

## 从这里开始

- **运行现有主线**：双击 `app\street-geolocator-streetclip\启动.bat`。脚本按自身位置定位项目根目录，不依赖旧绝对路径。后端 `127.0.0.1:8200`，前端 `http://localhost:5173`。
- **看产品与算法说明**：`app\street-geolocator-streetclip\README.md`，含真实指标、模型许可、快速启动和内部目录。
- **看检索路线实验**：`research\geo-dinov2-lab\README.md`。其 `lab/paths.py` 会自动定位同目录下的主应用和 `research/benchmarks`。
- **安装旧发布版**：`releases\v1.0.0\RELEASE_NOTES.md`；三个分卷需全部下载并解压到同一目录。

## 原路径对照

原先 `geo-projects` 中放在本模型版的内容，现位置如下（相对本目录）：

| 原 `geo-projects` 下的位置 | 现位置 |
|---|---|
| `street-geolocator-streetclip/` | `app/street-geolocator-streetclip/` |
| `geo-dinov2-lab/` | `research/geo-dinov2-lab/` |
| `bench_compare/` | `research/benchmarks/` |
| `release/` | `releases/v1.0.0/` |
| `street-geolocator-插件-v11.zip` | `releases/browser-extension/street-geolocator-插件-v11.zip` |
| `_archive/` | `archive/` |
| `docs/`（插件设计文档） | `../streetview-geolocation-dsh-plugin/docs/` |

历史文档中出现的旧目录名和旧绝对路径属于当时记录；以本 README 的映射和当前 `启动.bat` 为准。主应用与实验项目仍是独立 Git 仓库，模型权重、`backend/data`、`node_modules` 等本机资产保持原位未清理。
