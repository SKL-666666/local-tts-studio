# 路网、地形等真实数据从哪里取，怎么用 Python 大范围筛

## 0. 先修正识图路线

默认不再接 OCR。全景和高分辨率裁切图直接交给原生多模态模型：它同时读文字、字形、颜色、排列和街景语境；读不稳就放大/换角度再看，仍不稳才保留多个读法。OCR 只适合在**目标题集上实测比模型直读更准**的具体小字/外文场景中做可选复核，不能当作默认识别层。这里的图像放大/裁切是给 VLM 更好的输入，不是先转成 OCR 文本。

下面所有数据都由 Python 取数、过滤、算几何；VLM 只提出“要找什么”和解释结果。

---

## 1. 路网：三个全球级入口加一个在线补充

### 1.1 OSM PBF 区域抽取 + Pyrosm/Osium（查道路 tag、公路编号最直接）

**去哪下：**

- 全球抽取索引：[Geofabrik index-v1.json](https://download.geofabrik.de/index-v1.json) / [下载站](https://download.geofabrik.de/)
- 亚洲页：[download.geofabrik.de/asia.html](https://download.geofabrik.de/asia.html)；可按国家/地区下 `*-latest.osm.pbf`，例如台湾为 `https://download.geofabrik.de/asia/taiwan-latest.osm.pbf`
- 大区域再拆：先按国家/省下 PBF，别一开始拉全球 planet。PBF 包含 `highway`、`ref`、`name`、`surface`、`oneway`、`maxspeed`、`lanes`、`width` 等原始 tag，适合查路号、路牌规则、道路形态。

```powershell
# PowerShell 下载（示例：台湾）
Invoke-WebRequest -Uri "https://download.geofabrik.de/asia/taiwan-latest.osm.pbf" -OutFile "taiwan-latest.osm.pbf"
```

```bash
# 先按 tag 把大区域压成小文件，再交给 Python；Pyrosm 也可直接读 PBF
pip install pyrosm
osmium tags-filter taiwan-latest.osm.pbf w/highway -o taiwan-roads.osm.pbf
```

```python
from pyrosm import OSM

osm = OSM("taiwan-roads.osm.pbf")
roads = osm.get_data_by_custom_criteria(
    custom_filter={"highway": ["motorway", "trunk", "primary", "secondary", "tertiary"]},
    tags_to_keep=["ref", "name", "surface", "oneway", "maxspeed", "lanes", "width"],
    keep_nodes=False,
    keep_relations=False,
)
print(roads.columns.tolist())

# ref 可能是 "R45" 或多值 "R45;M4"；按完整编号命中，避免子串误报
hit = roads[roads["ref"].fillna("").str.contains(r"(?:^|;)\s*R45\s*(?:;|$)", regex=True)].copy()
cols = [c for c in ["id", "highway", "ref", "name", "surface", "oneway", "maxspeed", "lanes", "width", "geometry"] if c in hit.columns]
hit[cols].to_file("road_R45_hits.gpkg", driver="GPKG")
```

注意：`custom_filter` 是过滤来源标签，多个 key 的组合语义要按 Pyrosm 文档核对；**拿到 GeoDataFrame 后再用 ref 正则后过滤**最稳。`highway` 条件可改成你要查的任意道路等级。

**只查小范围/边走边查**可用 Overpass；不要把大陆级查询压给公共 Overpass：

```python
import requests

q = """
[out:json][timeout:60];
area["ISO3166-1"="ZA"][admin_level=2]->.a;
way["highway"]["ref"~"(^|;)R45(;|$)"](area.a);
out geom;
"""
r = requests.post("https://overpass-api.de/api/interpreter", data={"data": q}, timeout=120)
data = r.json()  # elements -> 每条 way 的 tags + geometry
```

也可用 `osmnx.features_from_bbox(bbox, tags=...)`，但它底层也是 Overpass，适合小框验证，不适合大范围批量枚举。

**查路线关系而不是单个 way：** OSM 的 `type=route + route=road + ref=...` relation 才是完整路线；PBF 用 Osmium/route relation 或 Overpass 查 relation 后取 members。普通 `way` 只能给路段，不能假定是整条路。

### 1.2 Overture Maps 交通主题（全球、云端 GeoParquet、适合大批量）

- 文档：[Transportation Guide](https://docs.overturemaps.org/guides/transportation/)
- 最新版本目录：[stac.overturemaps.org/catalog.json](https://stac.overturemaps.org/catalog.json)，本次查询 `latest=2026-12-16.0`；每月更新，代码里动态取，不写死。
- 数据路径：`s3://overturemaps-us-west-2/release/<release>/theme=transportation/type=segment/*`
- 来源：OSM + TomTom 等；许可 ODbL。字段随 schema 演进，常见有 `class`、`subclass`、`names`、`road_surface`、`road_flags`、`speed_limits`、`geometry`；具体列以当前 schema 为准。
- 适合：全球城市道路等级、道路属性、道路宽度/铺装这类粗筛；**公路编号 `ref` 仍优先 OSM PBF**。

小范围直接 CLI：

```bash
pip install overturemaps
overturemaps download --bbox=120.0,21.9,122.0,25.3 -f geojson --type=segment -o roads.geojson
```

大范围：不用全量下载，在 DuckDB 里先按 bbox 分区和需要的列读取，再只导出候选。

```python
import duckdb, requests

release = requests.get("https://stac.overturemaps.org/catalog.json", timeout=30).json()["latest"]
path = f"s3://overturemaps-us-west-2/release/{release}/theme=transportation/type=segment/*"
xmin, ymin, xmax, ymax = 120.0, 21.9, 122.0, 25.3   # 示例框，按候选区域替换

con = duckdb.connect()
con.execute("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';")
sql = f"""
COPY (
    SELECT id, class, subclass, names, road_surface, geometry
    FROM read_parquet('{path}')
    WHERE bbox.xmin < {xmax} AND bbox.xmax > {xmin}
      AND bbox.ymin < {ymax} AND bbox.ymax > {ymin}
      AND class IN ('motorway', 'trunk', 'primary', 'secondary')
) TO 'roads_aoi.parquet' (FORMAT PARQUET);
"""
con.execute(sql)
print("saved roads_aoi.parquet")
```

如果 `bbox` 列或字段名因版本变化报错，先 `DESCRIBE SELECT * FROM read_parquet('<path>') LIMIT 1` 看真实 schema，再改 SELECT；不要为了跑通而把整个全球表拉进 pandas。之后可在 DuckDB/GeoPandas 里做 `ST_Intersects`、长度、方向、起终点等筛选。

### 1.3 官方路网（核验/专项国家用）

- 美国：[Census TIGER/Line](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.html)，可直接按州/县下载 shapefile，`geopandas.read_file("tl_..._roads.zip")` 或 `pyogrio` 批量读，按 `MTFCC`/名称/bbox 过滤。
- 英国：[OS Data Hub Open Roads](https://osdatahub.os.uk/downloads/open/OpenRoads)，官方开放道路，适合替换/核对 OSM 缺失。
- 其他国家/地区：交通部、统计局、国家测绘机构；如果做当地定向图寻，官方道路表可作为交叉验证层，不要指望一套美国数据覆盖世界。

---

## 2. 地形：DEM 用公开 COG 读候选窗口

### 2.1 Copernicus DEM GLO-30（全球 30m，当前可直接远程读）

- 数据页：[AWS Open Data: Copernicus DEM](https://registry.opendata.aws/copernicus-dem/)
- 桶：`https://copernicus-dem-30m.s3.amazonaws.com/`；COG 按 1°×1° 瓦片存，公共 HTTPS，无 Key。
- 性质：**DSM**，包含建筑和植被表面，不是裸地 DTM。测山形轮廓可用；城市中被高楼遮挡、植被高度影响时要记住这个偏差。
- 瓦片命名：`Copernicus_DSM_COG_10_{N/S}{lat:02d}_00_{E/W}{lon:03d}_00_DEM.tif`

```python
import rasterio
from rasterio.windows import from_bounds

def glo30_url(lat: int, lon: int) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    tag = f"{ns}{abs(lat):02d}_00_{ew}{abs(lon):03d}_00_DEM"
    return f"/vsicurl/https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_{tag}/Copernicus_DSM_COG_10_{tag}.tif"

# 示例：瑞士附近一块 1°瓦片内的一小块；bbox 用经纬度
with rasterio.open(glo30_url(47, 8)) as src:
    print(src.crs, src.res, src.nodata)  # 示意：EPSG:4326，约30m
    win = from_bounds(8.05, 47.05, 8.20, 47.20, src.transform)
    dem = src.read(1, window=win).astype("float32")
    nodata = src.nodata
```

**怎么大范围筛：** 先由路网/文字线索缩到若干候选区域，再只读这些区域覆盖的 DEM 窗口；不要在扫描阶段全球下载所有瓦片。若要全区域离线分析，按候选国家预下载 tile 索引 + 用 `rasterio`/`rioxarray` 建本地 mosaic。

### 2.2 用 DEM 做地形判据，而不是只看一张高程图

对每个候选点拿一个小窗口即可算：

- 坡度/坡向、到山谷/山脊相对位置；
- 给定一个或多个观测方位角，沿射线按距离取 DEM 点，算仰角 `atan2(z - z_obs, distance)`，取最大值得到**理论天际线**；
- 与全景中看到的山脊高度/轮廓、哪边有遮挡比较，残差小的候选加分。

伪代码：

```python
import numpy as np
from pyproj import Geod

geod = Geod(ellps="WGS84")
def skyline(lon, lat, dem_sampler, z_obs, eye_h=1.6, az_step=2, dmax=40000):
    out = {}
    for az in range(0, 360, az_step):
        dist = np.arange(50, dmax + 50, 50.0)
        lons, lats, _ = geod.fwd([lon]*len(dist), [lat]*len(dist), [az]*len(dist), dist)
        z = np.asarray(dem_sampler(lons, lats))   # 从裁剪好的 DEM 采样 z
        z_rel = z - (z_obs + eye_h)
        with np.errstate(invalid="ignore"):
            ang = np.degrees(np.arctan2(z_rel, dist))
        out[az] = float(np.nanmax(ang))
    return out
```

高精度 3D 遮挡另说，但做候选排序和快速验证，DEM 天际线比凭“山看起来像”可靠得多。

### 2.3 裸地 DEM / 更高分辨率补充

- **FABDEM**：基于 Copernicus DEM 去除森林/建筑偏差的裸地产品，可看 [FABDEM 镜像/说明](https://huggingface.co/buckets/links-ads/fabdem/tree/README.md)；注意它通常带非商业许可，且第三方镜像的版本/覆盖需自行核实，商业使用或精度敏感场景用前查清许可与官方源。
- **NASA SRTM / NASADEM、ALOS AW3D30**：全局约 30m，可从 Earthdata / OpenTopography / Google Earth Engine 取，很多需要账号或 API key；没有 Copernicus 方便时作为备选。
- **USGS 3DEP**（美国更高分辨率/激光）：[USGS 3DEP 数据](https://www.usgs.gov/3d-elevation-program) + [AWS Open Data 注册页](https://registry.opendata.aws/usgs-lidar/)，或 Python `py3dep`。美国以外分辨率/许可不一致。

---

## 3. “3D 数据”具体指哪几种、各自能做什么

### 3.1 2.5D 建筑：足迹 + 高度 + 层数

**Overture Buildings / BuildingPart**（全球 GeoParquet）

- 文档：[Building schema](https://docs.overturemaps.org/schema/reference/buildings/building/)
- 路径：`s3://overturemaps-us-west-2/release/<release>/theme=buildings/type=building/*`；`building_part` 也有。
- 字段：`height`（米）、`num_floors`、`min_height`、`min_floor`、`has_parts`、`geometry` 等；不是每个建筑都有高度，很多只有足迹，不能把缺值当 0 米。
- 用 DuckDB 按 bbox 读候选城市/街区，再过滤 `height IS NOT NULL`、按高度区间/层数统计。它用于**粗建筑高度/街区形态**，不是精确天际线。

**Google Open Buildings 2.5D Temporal**（区域限定，有高度估计）

- 说明：[Open Buildings 2.5D Temporal Dataset](https://sites.research.google/gr/open-buildings/temporal/)
- 2016–2023 年、有效约 4m，建筑存在/分数计数/高度；覆盖非洲、南亚、东南亚、拉丁美洲和加勒比。不是全球。
- 通过 Earth Engine（数据集 `GOOGLE_Research/open-buildings-temporal_v1`）按 bbox/年份导出，或按其 Google Cloud Storage 方式读取；Python 要 `earthengine-api` 并完成认证。适合这些地区，不可当全球图层。

**OSM 建筑**：PBF 里的 `building`、`building:levels`、`height`，覆盖/质量按地区差异大；可用 Pyrosm `get_buildings()` 按区域筛。

### 3.2 真正的 3D：LiDAR / 点云 / 3D Tiles

没有一份免费、全球均匀、高分辨率的街景级 3D 建筑数据集。按需：

- 美国：[USGS 3DEP LiDAR](https://registry.opendata.aws/usgs-lidar/)（Entwine Point Tiles / EPT 格式，部分 requester-pays），用 PDAL（`readers.ept`）或 `laspy` 取点/地面分类；可算真实树冠/建筑高度、遮挡。
- 欧洲/其他国：国家/省级点云平台，如荷兰 AHN、法国 IGN LiDAR HD、瑞士 swisstopo、英国 EA LiDAR 等；需按目标国查具体开放接口。
- 商用：Google Photorealistic 3D Tiles / Cesium ion 等可拿真实 3D 场景，但有 API key、配额和条款；适合采样/演示，不适合不配额度的全球枚举。

**实用原则：** 你的用例是“从街景图像判断位置”，优先顺序是 **DEM 天际线/坡度（全球现成）→ 候选城市建筑高度粗统计（Overture）→ 局部高精 LiDAR/3D Tiles 验证（只对 Top-K）**，不要把全球 3D 渲染当必需基座。

---

## 4. 其他可同样“Python 按 bbox/属性筛”的图层

- **土地覆盖/植被**：ESA WorldCover 10m（2020/2021，COG/瓦片）；Dynamic World 10m 近实时（Google Earth Engine）。
- **海岸/水系**：GSHHG 海岸线；HydroSHEDS/HydroRIVERS 河网；OSM `waterway`、`natural=water` 从 PBF 提取。
- **气候**：WorldClim 2.1、Beck et al. 2023 Köppen-Geiger、ERA5（Copernicus CDS API）或 NASA POWER；这些是“区域概率分布”的先验，不是绝对位置。
- **行政/地名**：geoBoundaries、Overture Divisions、GeoNames；OSM 的 admin relation 做边界包含/点在多边形内用 `shapely`/`pyogrio`/`geopandas.sjoin`。
- **街景覆盖**：通常没有统一公开全球 polygon API；Mapillary/KartaView 等开放 street-level 数据的覆盖和元数据可查，但 Google/百度街景覆盖代需另行采集验证，不能假设 OSM 有路就一定有对应街景。

读取建议：云上数据优先 GeoParquet / COG 的列裁剪+bbox/window 读取；本地大表用 DuckDB 或 PostGIS 加空间索引；小范围验证用 GeoPandas。不要用 LLM 在 prompt 里手算经纬度或记路网。

---

## 5. 一个最小可跑组合（按实际筛选顺序）

1. **VLM 直读全景**：得到候选文本/路号/区号，保留备选。
2. **OSM PBF（Pyrosm/Overpass）**：按 `highway` 和 `ref` 找路段/路线几何；按区号表找区域。
3. **Overture DuckDB**：对候选区域补全道路 class/表面/宽度等软属性，产出路段候选表。
4. **Copernicus GLO-30**：仅对候选区域/点读 DEM 窗口，算天际线/坡度，与街景画面对照。
5. **Overture Buildings**：对 Top 候选查建筑高度/层数，粗筛城市形态；需要毫米/米级遮挡时才上 LiDAR/3D Tiles。
6. **网格/数据库统一打分**：硬约束先剪枝，软证据用似然/加权分数排序；检索结果写入证据账本，不直接输出“答案”。

这套数据都在外部公开云或官方站点；Python 负责取数、裁剪、几何计算和候选打分，VLM 负责读图和用证据做解释。

---

## 6. 在线数据源复核（2026-12-17 实测修正）

### 6.1 全球免费街景：有，但要区分“免 Key”与“覆盖密度”

- **KartaView：免 Key、当前网络可直连，已实测可取照片列表和图片。**
  - 公开文档：<https://kartaview.org/doc/photos>、<https://kartaview.org/doc/authentication>。
  - 新 API 主机 `https://api.kartaview.org`；照片查询示例：
    `GET https://api.kartaview.org/2.0/photo/?lat={lat}&lng={lng}&zoomLevel=15&join=sequence&orderBy=id&orderDirection=desc`
  - 旧主机 `api.openstreetcam.org` 本次因证书/连接失败，不再作为入口；新主机连接快且开放 CORS。
  - 判断成功必须看响应体 `status.apiCode == 600`，不能只看 HTTP 200。实测：北京 `result.data=[]`，苏黎世返回 3 条，雅加达返回大量记录；各自首个 `imageProcUrl` 实测返回 `206 image/jpeg`。
  - 记录字段含 `id`、`sequenceId`、`lat`、`lng`、`heading`、`fieldOfView`、`imageThUrl/imageProcUrl/imageLthUrl` 等，可直接作为 AI 观察候选点周边的地面证据。
  - **限制：**覆盖是众包的，城市/国家差异很大（不能假设有路就有图），不是 Google 式连续全球街景；文档称公开端点免费、匿名可用，更高请求额度需认证，未找到明确匿名数值限流，不能视为高并发 SLA。
- **Mapillary：全球覆盖更广的免费来源，但需要免费 Token。** 文档给出的限额：实体 API 每 app 60,000 次/分钟、bbox 搜索每 app 10,000 次/分钟、瓦片每日 50,000 次；免费含商用。当前网络连接超时，作为“若部署端可通境外”的高覆盖候选。
- **Panoramax：**免 Key、联邦开放，但覆盖集中在法国/欧洲，不能算全球均匀可用。
- **Mapilio：**约 20M 图、约 70 国，但没有公开 API，不能作为程序数据源。
- **商业/非公开接口：** Google 街景、百度/腾讯全景（国内，需免费 Key，百度额度见前文）、各家的非公开包装库，分别受付费/配额/稳定性约束；不要把内部接口当稳定底座。

**结论修正：** KartaView 是“全球众包覆盖 + 免费 + 免 Key + 当前可直连”的真实候选；Mapillary 是“全球更密覆盖 + 免费 Token + 当前网络不通”。两者都不等于 Google 街景覆盖与画质。

### 6.2 路网：免 Key 的高并发入口是矢量瓦片，不是 Overpass

- **OpenFreeMap（首选在线路网瓦片）**
  - <https://openfreemap.org/>；注册/API Key 均不需要，公开实例声明**不限请求数且允许商用**，但**不保证 SLA**。
  - 先取 TileJSON <https://tiles.openfreemap.org/planet>，使用其 `tiles` 模板（本次为 `https://tiles.openfreemap.org/planet/20261214_190122_pt/{z}/{x}/{y}.pbf`），不要硬编码日期；`minzoom=0`、`maxzoom=14`。
  - 数据是 OSM 的 OpenMapTiles MVT schema，需按 z/x/y 下载并用 `mapbox-vector-tile` 等解码：
    - `transportation`：道路几何，含 `class`、`brunnel`、`bridge/tunnel`（以实际字段为准）、`oneway`、`layer`、`surface` 等；
    - `transportation_name`：道路名称、`ref`、`route_N_ref`、`network`、`class` 等，可用来自动核对路号/路名。
  - 本次实际解码 z14 瓦片：北京 `transportation_name` 138 要素、137 个名称（如南池子大街、前门大街），但该瓦片 `ref` 为空；苏黎世 549 要素、540 个名称、18 个非空 `ref`（3/4/17 等）及 `route_1_ref`；阿德莱德 328 要素、328 个名称、无 `ref`。说明名称/几何覆盖充足，**道路编号属性依地区/道路等级而变，必须在目标区实测**。
  - **不是按属性检索的 API：**只能按坐标/瓦片拉取后在本地过滤，没有“查全球所有 ref=R45 的路段”在线查询；且 z14 是概括后的数据，不能当 z16+ 高精车道几何。全量全球按 ref 枚举仍需 Overture GeoParquet+DuckDB 或 OSM PBF 离线批处理。
  - 使用边界：官方对离线批量下载写明单次 ≤3,000 瓦片且 ≤50 MB、≤4 并发、带唯一 User-Agent；更大需联系。公开实例适合按候选区域取瓦片，不等于可以无边界扫全球。
- **VersaTiles `osm-vector`（免 Key 备用）**：TileJSON `https://tiles.versatiles.org/tiles/osm-vector/tiles.json`，Shortbread schema、`maxzoom=14`，含 `streets`、`street_labels`（有 `ref`、`name`、`kind`、`bridge`、`tunnel` 等）；个人维护的公开演示服务，免费但可限速/下线，无 SLA。
- **Overpass：**保留做“按精确 tag/relation 做小 bbox 查询”（如验证某条 road relation 的完整成员），不用于高并发批量；公共主站每 IP 约 2 并发槽，本次大量 502/406。
- **结论修正：**之前只测 Overpass 就得出“路网没有免 Key 高并发”是选错了接口层。取道路几何/名称/编号做候选验证，OpenFreeMap 免 Key 瓦片是高并发友好主选；以属性为条件的全球大范围检索则是另一类批处理问题，需离线数据。
