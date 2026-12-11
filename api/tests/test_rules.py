from app.demo import build_demo_evidence
from app.rules import evaluate_comparison, evaluate_requirement
from app.schemas import (
    Category,
    HomeStatus,
    Requirement,
    VerdictStatus,
)


def requirements(*, park_required: bool = False) -> list[Requirement]:
    return [
        Requirement(
            id="commute-limit",
            category=Category.COMMUTE,
            max_value=40 * 60,
            required=True,
        ),
        Requirement(
            id="park-limit",
            category=Category.PARK,
            max_value=15 * 60,
            required=park_required,
        ),
    ]


def test_threshold_includes_equal_limit_and_rejects_one_second_over() -> None:
    commute = next(
        item for item in build_demo_evidence(["home-a"]) if item.category == Category.COMMUTE
    )
    at_limit = commute.model_copy(update={"duration_sec": 40 * 60})
    one_second_over = commute.model_copy(update={"duration_sec": 40 * 60 + 1})
    requirement = requirements()[0]

    assert evaluate_requirement("home-a", requirement, [at_limit]).status == VerdictStatus.PASS
    assert evaluate_requirement("home-a", requirement, [one_second_over]).status == VerdictStatus.FAIL


def test_missing_or_unconfirmed_evidence_is_unknown() -> None:
    requirement = requirements()[0]
    assert evaluate_requirement("home-a", requirement, []).status == VerdictStatus.UNKNOWN

    commute = next(
        item for item in build_demo_evidence(["home-a"]) if item.category == Category.COMMUTE
    )
    uncertain_origin = commute.origin.model_copy(update={"entrance_confirmed": False})
    uncertain = commute.model_copy(update={"origin": uncertain_origin})
    assert evaluate_requirement("home-a", requirement, [uncertain]).status == VerdictStatus.UNKNOWN

    missing_duration = commute.model_copy(update={"duration_sec": None})
    assert (
        evaluate_requirement("home-a", requirement, [missing_duration]).status
        == VerdictStatus.UNKNOWN
    )


def test_demo_summaries_match_both_threshold_states() -> None:
    evidence = build_demo_evidence(["home-a", "home-b"])
    commute_only = evaluate_comparison(["home-a", "home-b"], evidence, requirements())
    both_required = evaluate_comparison(
        ["home-a", "home-b"], evidence, requirements(park_required=True)
    )

    assert commute_only.overall_status.value == "only_a_meets"
    assert [home.status for home in commute_only.homes] == [
        HomeStatus.MEETS_REQUIREMENTS,
        HomeStatus.NOT_MET,
    ]
    assert both_required.overall_status.value == "both_not_met"


def test_swapping_candidate_order_preserves_each_home_result() -> None:
    evidence = build_demo_evidence(["home-a", "home-b"])
    normal = evaluate_comparison(["home-a", "home-b"], evidence, requirements(park_required=True))
    reversed_order = evaluate_comparison(
        ["home-b", "home-a"], list(reversed(evidence)), requirements(park_required=True)
    )

    assert {item.home_id: item.status for item in normal.homes} == {
        item.home_id: item.status for item in reversed_order.homes
    }


def test_no_required_conditions_remains_comparison_only() -> None:
    optional_requirements = [
        item.model_copy(update={"required": False}) for item in requirements()
    ]
    result = evaluate_comparison(
        ["home-a", "home-b"],
        build_demo_evidence(["home-a", "home-b"]),
        optional_requirements,
    )

    assert result.overall_status.value == "comparison_only"
    assert all(home.status == HomeStatus.COMPARISON_ONLY for home in result.homes)
