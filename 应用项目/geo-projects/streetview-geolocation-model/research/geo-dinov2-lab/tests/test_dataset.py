"""数据层回归：无污染、标签完整、幂等。"""
import json
import os

from lab import dataset, paths


def test_build_is_idempotent():
    a = dataset.build()
    b = dataset.build()
    assert a == b


def test_no_contamination():
    dataset.assert_no_contamination()


def test_labels_complete():
    for r in dataset.seed():
        assert r["country"], f"种子缺标签: {r['file']}"
    for r in dataset.test():
        assert r["country"], f"测试缺标签: {r['file']}"


def test_files_exist():
    for r in dataset.seed():
        assert os.path.exists(os.path.join(paths.SEED_IMG, r["file"]))
    for r in dataset.test():
        assert os.path.exists(os.path.join(paths.TEST_DIR, r["file"]))


def test_seed_growth_is_idempotent():
    """重复加入同一张图不得产生重复条目。"""
    rows = dataset.seed()
    target = os.path.join(paths.SEED_IMG, rows[0]["file"])
    n0 = len(dataset.seed())
    dataset.add_to_seed(target, rows[0]["country"], origin="test")
    n1 = len(dataset.seed())
    assert n1 == n0, "重复入库未被拦截"
