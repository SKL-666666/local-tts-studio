"""路径与配置常量。"""
from __future__ import annotations

import os

LAB = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(LAB)                       # research/geo-dinov2-lab/
PROJECTS = os.path.dirname(os.path.dirname(ROOT)) # streetview-geolocation-model/
MAIN = os.path.join(PROJECTS, "app", "street-geolocator-streetclip")
BENCH = os.path.join(PROJECTS, "research", "benchmarks")
WEIGHTS = os.path.join(BENCH, "weights", "dinov2")

DATA = os.path.join(ROOT, "data")
SEED_IMG = os.path.join(DATA, "seed", "images")
SEED_META = os.path.join(DATA, "seed", "meta.json")
TEST_DIR = os.path.join(DATA, "test", "holdout")
TEST_META = os.path.join(DATA, "test", "holdout.json")
MANIFEST = os.path.join(DATA, "manifest.json")
FEATURES = os.path.join(DATA, "cache", "features.npz")
DOCS = os.path.join(ROOT, "docs")

# 主项目数据源
SRC_GALLERY_JSON = os.path.join(MAIN, "backend", "app", "retrieval", "gallery.json")
SRC_GALLERY_IMG = os.path.join(MAIN, "backend", "data", "dinov2_gallery", "images")
SRC_BENCH = os.path.join(BENCH, "bench_final")
SRC_GT = os.path.join(SRC_BENCH, "ground_truth.json")
SRC_CAT = os.path.join(SRC_BENCH, "categories.json")

DINOV2_ID = "facebook/dinov2-large"
DINOV2_LOCAL = os.path.join(WEIGHTS, "model.safetensors")
