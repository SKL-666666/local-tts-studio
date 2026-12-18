"""进化数据库：SQLite 单文件存 图片元数据 + DINOv2特征 + 进化日志。

为什么不用 json+npz（原方案）：
- 需要**事务**：入库一张图后跑回归，掉分就回滚（防稀释），json做不到原子回滚
- 需要**增量增删**：纠正入库、回滚删除，都要原子且可查历史
- 需要**账本**：每次预测/纠正/回归完整记录（自我进化要可追溯）

表结构：
  images(id, file, country, city, scene, src, md5, lat, lng, active, added_at)
  features(id→images, vec BLOB)      # 1024×float32
  evolution(id, ts, op, image_md5, pred, truth, correct, holdout_before,
            holdout_after, ingested, rolled_back, note)  # 闭环账本
  meta(k, v)                          # 如 gamma、版本
"""
from __future__ import annotations

import os
import sqlite3
import threading
from datetime import datetime

import numpy as np

from . import paths

DB_PATH = os.path.join(paths.DATA, "evolution.db")
_lock = threading.Lock()
_conn: sqlite3.Connection | None = None

_SCHEMA = """
CREATE TABLE IF NOT EXISTS images(
  id INTEGER PRIMARY KEY,
  file TEXT UNIQUE NOT NULL,
  country TEXT NOT NULL,
  city TEXT DEFAULT '',
  scene TEXT DEFAULT '',
  src TEXT DEFAULT '',
  md5 TEXT UNIQUE,
  lat REAL, lng REAL,
  active INTEGER DEFAULT 1,
  added_at TEXT
);
CREATE TABLE IF NOT EXISTS features(
  id INTEGER PRIMARY KEY,
  vec BLOB NOT NULL,
  FOREIGN KEY(id) REFERENCES images(id)
);
CREATE TABLE IF NOT EXISTS evolution(
  id INTEGER PRIMARY KEY,
  ts TEXT,
  op TEXT,
  image_md5 TEXT,
  image_file TEXT,
  country TEXT,
  pred_before TEXT,
  truth TEXT,
  corrected INTEGER,
  holdout_before REAL,
  holdout_after REAL,
  ingested INTEGER,
  rolled_back INTEGER,
  note TEXT
);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX IF NOT EXISTS idx_images_country ON images(country);
CREATE INDEX IF NOT EXISTS idx_images_active ON images(active);
"""


def conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.executescript(_SCHEMA)
            _conn.commit()
        return _conn


def close() -> None:
    global _conn
    with _lock:
        if _conn is not None:
            _conn.close()
            _conn = None


# ── 写入 ──
def add_image(file: str, country: str, vec: np.ndarray, city: str = "",
              scene: str = "", src: str = "", md5: str = "",
              lat: float = 0.0, lng: float = 0.0) -> int | None:
    """幂等：同 md5 已存在则返回已有 id（不重复）。返回 image id。"""
    c = conn()
    with _lock:
        if md5:
            row = c.execute("SELECT id FROM images WHERE md5=?", (md5,)).fetchone()
            if row:
                return int(row["id"])
        cur = c.execute(
            "INSERT INTO images(file,country,city,scene,src,md5,lat,lng,active,added_at)"
            " VALUES(?,?,?,?,?,?,?,?,1,?)",
            (file, country, city, scene, src, md5, lat, lng,
             datetime.now().isoformat(timespec="seconds")))
        img_id = cur.lastrowid
        v = np.asarray(vec, dtype=np.float32).reshape(-1)
        c.execute("INSERT INTO features(id,vec) VALUES(?,?)",
                  (img_id, sqlite3.Binary(v.tobytes())))
        c.commit()
        return int(img_id)


def deactivate(image_md5: str) -> bool:
    """软删除（回滚用）：置 active=0，特征保留但不参与检索。"""
    c = conn()
    with _lock:
        cur = c.execute("UPDATE images SET active=0 WHERE md5=?", (image_md5,))
        c.commit()
        return cur.rowcount > 0


def log_evolution(**kw) -> int:
    c = conn()
    with _lock:
        kw["ts"] = kw.get("ts") or datetime.now().isoformat(timespec="seconds")
        cols = ",".join(kw.keys())
        ph = ",".join("?" * len(kw))
        cur = c.execute(f"INSERT INTO evolution({cols}) VALUES({ph})",
                        tuple(kw.values()))
        c.commit()
        return int(cur.lastrowid)


# ── 读取（检索用）──
def load_active() -> tuple[np.ndarray, list[str], list[str]]:
    """活跃图的 (特征矩阵, 国家列表, 文件列表)。"""
    c = conn()
    with _lock:
        rows = c.execute(
            "SELECT i.id,i.country,i.file,f.vec FROM images i "
            "JOIN features f ON f.id=i.id WHERE i.active=1").fetchall()
    if not rows:
        return np.zeros((0, 1024), np.float32), [], []
    feats = np.stack([np.frombuffer(r["vec"], dtype=np.float32) for r in rows])
    labels = [r["country"] for r in rows]
    files = [r["file"] for r in rows]
    return feats, labels, files


def count(active_only: bool = True) -> int:
    c = conn()
    q = "SELECT COUNT(*) n FROM images" + (" WHERE active=1" if active_only else "")
    return int(c.execute(q).fetchone()["n"])


def stats() -> dict:
    c = conn()
    with _lock:
        by_c = {r["country"]: r["n"] for r in c.execute(
            "SELECT country,COUNT(*) n FROM images WHERE active=1 GROUP BY country")}
        n = count(True)
        n_all = count(False)
        ev = c.execute("SELECT COUNT(*) n FROM evolution").fetchone()["n"]
    return {"active": n, "total": n_all, "countries": len(by_c),
            "evolution_records": ev, "per_country": by_c}


def get_meta(k: str, default: str | None = None) -> str | None:
    r = conn().execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return r["v"] if r else default


def set_meta(k: str, v: str) -> None:
    c = conn()
    with _lock:
        c.execute("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)", (k, v))
        c.commit()


def bootstrap_from_seed() -> dict:
    """把现有 seed meta+features 一次性导入数据库（幂等）。"""
    import json as _json
    if count(False) > 0:
        return stats()
    from . import encode
    seed = encode.load_features("seed")
    rows = {r["file"]: r for r in _json.load(
        open(paths.SEED_META, encoding="utf-8"))} if os.path.exists(paths.SEED_META) else {}
    n = 0
    for i, f in enumerate(seed["files"]):
        r = rows.get(f, {})
        add_image(f, seed["labels"][i], seed["feats"][i],
                  city=r.get("city", ""), src=r.get("src", ""),
                  md5=r.get("md5", ""), lat=r.get("lat", 0),
                  lng=r.get("lng", 0))
        n += 1
    return stats()
