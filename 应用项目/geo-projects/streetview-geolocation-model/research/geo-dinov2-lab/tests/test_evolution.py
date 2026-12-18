"""自我进化闭环回归：预测可用、纠正入库幂等、日志落盘、回归不崩。"""
import json
import os
import tempfile

from lab import dataset, evolve, paths


def test_predict_runs():
    rows = dataset.seed()
    img = os.path.join(paths.SEED_IMG, rows[0]["file"])
    r = evolve.predict(img)
    assert "top1" in r and r["n_seed"] > 0


def test_correct_is_idempotent():
    """同一张图纠正两次不得重复入库。"""
    rows = dataset.seed()
    img = os.path.join(paths.SEED_IMG, rows[0]["file"])
    n0 = len(dataset.seed())
    evolve.correct(img, rows[0]["country"], run_regression=False)
    n1 = len(dataset.seed())
    evolve.correct(img, rows[0]["country"], run_regression=False)
    n2 = len(dataset.seed())
    assert n1 == n0, "首次纠正新增异常"
    assert n2 == n1, "重复纠正未被拦截"


def test_log_written():
    rows = dataset.seed()
    img = os.path.join(paths.SEED_IMG, rows[0]["file"])
    evolve.correct(img, rows[0]["country"], run_regression=False)
    p = os.path.join(paths.DOCS, "evolution_log.jsonl")
    assert os.path.exists(p), "进化日志未生成"
    lines = [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
    assert any(e.get("op") == "correct" for e in lines)


def test_holdout_never_in_seed():
    """回归：测试集图绝不因纠正误入种子库。"""
    dataset.assert_no_contamination()
