# 街景地理定位 DSH 插件版

> 目录英文名：`streetview-geolocation-dsh-plugin`  
> 整理日期：2026-12-18  
> 姊妹项目：[街景地理定位 Model 版](../streetview-geolocation-model/README.md)

本目录是「街景地理定位 DSH 插件版」的独立工作区，用于承载后续的 DeepSeek Harness 插件设计、源码、配置与测试。

> 当前状态：这里已有统一研究方案，以及前期的认知架构、工具检索和数据源设计文档；DSH 插件尚未实现。已有可运行的模型、网页、浏览器插件、权重与发行包都在姊妹目录 `streetview-geolocation-model/`。

## 设计文档

- [研究方案：图寻高手的证据推理与 AI 地理定位取证系统](docs/研究方案-图寻高手的证据推理与AI取证系统.md)（总纲：人类策略、系统架构、工具与数据源、分阶段落地）
- [图寻高手的认知架构与AI能力设计](docs/图寻高手的认知架构与AI能力设计.md)
- [AI地理搜索与枚举的具体设计](docs/AI地理搜索与枚举的具体设计.md)
- [真实空间数据源与Python大范围筛选](docs/真实空间数据源与Python大范围筛选.md)

## 目录边界

- **DSH 插件版（本目录）**：规划并实现面向 DSH 的定位分析插件，包括分析策略、工具调用与检索编排。
- **Model 版（同级目录）**：已有模型与产品，包括 StreetCLIP + DINOv2 检索主线、独立实验、评测以及历史发布包。

后续新增 DSH 插件源码与测试时，直接放在本目录，不移动模型版中的运行资产。

## 快速入口

- 模型版总说明：[../streetview-geolocation-model/README.md](../streetview-geolocation-model/README.md)
- 启动已有应用：[../streetview-geolocation-model/app/street-geolocator-streetclip/启动.bat](../streetview-geolocation-model/app/street-geolocator-streetclip/启动.bat)
- 查看模型版实验：[../streetview-geolocation-model/research/geo-dinov2-lab/README.md](../streetview-geolocation-model/research/geo-dinov2-lab/README.md)
