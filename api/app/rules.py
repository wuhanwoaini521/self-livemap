from __future__ import annotations

from app.demo import HOME_LABELS
from app.schemas import (
    ComparisonResponse,
    Evidence,
    HomeResult,
    HomeStatus,
    OverallStatus,
    Requirement,
    Verdict,
    VerdictStatus,
)


def evaluate_comparison(
    home_ids: list[str], evidence: list[Evidence], requirements: list[Requirement]
) -> ComparisonResponse:
    verdicts = [
        evaluate_requirement(home_id, requirement, evidence)
        for requirement in requirements
        for home_id in home_ids
    ]
    home_results = [
        HomeResult(
            home_id=home_id,
            label=HOME_LABELS.get(
                home_id,
                next(
                    (
                        item.origin.label
                        for item in evidence
                        if item.home_id == home_id
                    ),
                    f"候选 {index + 1}",
                ),
            ),
            status=summarize_home(
                [verdict for verdict in verdicts if verdict.home_id == home_id],
                has_required=any(requirement.required for requirement in requirements),
            ),
        )
        for index, home_id in enumerate(home_ids)
    ]

    return ComparisonResponse(
        evidence=evidence,
        verdicts=verdicts,
        homes=home_results,
        overall_status=summarize_comparison(home_results),
    )


def evaluate_requirement(
    home_id: str, requirement: Requirement, evidence: list[Evidence]
) -> Verdict:
    matching = [
        item
        for item in evidence
        if item.home_id == home_id and item.category == requirement.category
    ]
    evidence_ids = [item.id for item in matching]

    if not requirement.required:
        return Verdict(
            home_id=home_id,
            requirement_id=requirement.id,
            status=VerdictStatus.NOT_REQUIRED,
            reason_code="comparison_only",
            evidence_ids=evidence_ids,
        )

    if not matching:
        return Verdict(
            home_id=home_id,
            requirement_id=requirement.id,
            status=VerdictStatus.UNKNOWN,
            reason_code="evidence_missing",
        )

    durations: list[int] = []
    has_uncertain_evidence = False
    for item in matching:
        endpoints_confirmed = (
            item.origin.entrance_confirmed and item.destination.entrance_confirmed
        )
        if not endpoints_confirmed or item.duration_sec is None or item.error_code:
            has_uncertain_evidence = True
            continue
        if item.duration_sec <= requirement.max_value:
            return Verdict(
                home_id=home_id,
                requirement_id=requirement.id,
                status=VerdictStatus.PASS,
                reason_code="within_limit",
                evidence_ids=[item.id],
            )
        durations.append(item.duration_sec)

    if has_uncertain_evidence or not durations:
        return Verdict(
            home_id=home_id,
            requirement_id=requirement.id,
            status=VerdictStatus.UNKNOWN,
            reason_code="route_not_comparable",
            evidence_ids=evidence_ids,
        )

    return Verdict(
        home_id=home_id,
        requirement_id=requirement.id,
        status=VerdictStatus.FAIL,
        reason_code="over_limit",
        evidence_ids=evidence_ids,
    )


def summarize_home(verdicts: list[Verdict], has_required: bool) -> HomeStatus:
    if any(item.status == VerdictStatus.FAIL for item in verdicts):
        return HomeStatus.NOT_MET
    if any(item.status == VerdictStatus.UNKNOWN for item in verdicts):
        return HomeStatus.NEEDS_REVIEW
    if not has_required:
        return HomeStatus.COMPARISON_ONLY
    return HomeStatus.MEETS_REQUIREMENTS


def summarize_comparison(homes: list[HomeResult]) -> OverallStatus:
    if all(home.status == HomeStatus.COMPARISON_ONLY for home in homes):
        return OverallStatus.COMPARISON_ONLY
    if any(home.status == HomeStatus.NEEDS_REVIEW for home in homes):
        return OverallStatus.NEEDS_REVIEW

    if len(homes) > 2:
        met_count = sum(
            home.status == HomeStatus.MEETS_REQUIREMENTS for home in homes
        )
        if met_count == len(homes):
            return OverallStatus.ALL_MEET
        if met_count == 0:
            return OverallStatus.NONE_MEET
        return OverallStatus.SOME_MEET

    if all(home.status == HomeStatus.NOT_MET for home in homes):
        return OverallStatus.BOTH_NOT_MET
    if all(home.status == HomeStatus.MEETS_REQUIREMENTS for home in homes):
        return OverallStatus.BOTH_MEET

    statuses = {home.home_id: home.status for home in homes}
    if set(statuses) != {"home-a", "home-b"}:
        return OverallStatus.SOME_MEET
    if len(homes) == 2 and statuses.get("home-a") == HomeStatus.MEETS_REQUIREMENTS:
        return OverallStatus.ONLY_A_MEETS
    if len(homes) == 2 and statuses.get("home-b") == HomeStatus.MEETS_REQUIREMENTS:
        return OverallStatus.ONLY_B_MEETS
    return OverallStatus.NEEDS_REVIEW
