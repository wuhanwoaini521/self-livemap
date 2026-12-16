from app.pair import PairRequest, rank_pair


def test_pair_prioritizes_shorter_longest_commute_and_keeps_unknowns():
    candidates = [{"first": a, "second": b} for a, b in
                  [(400, 600), (500, 500), (500, 601), (400, None), (None, 300)]]
    result = rank_pair(PairRequest(minutes=10, candidates=candidates))
    assert [r["index"] for r in result] == [1, 0, 3, 4, 2]
    assert [r["status"] for r in result] == ["pass", "pass", "unknown", "unknown", "over"]

\n