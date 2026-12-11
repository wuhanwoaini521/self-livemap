from __future__ import annotations

from app.schemas import Category, Evidence, LocationRef


HOME_LABELS = {
    "home-a": "云岚里（虚构）",
    "home-b": "松石巷（虚构）",
}
DEMO_HOME_IDS = tuple(HOME_LABELS)


def _location(location_id: str, label: str) -> LocationRef:
    return LocationRef(
        id=location_id,
        label=label,
        entrance_source="synthetic",
        # These are explicitly fictional endpoints, not verified real entrances.
        entrance_confirmed=True,
    )


def build_demo_evidence(home_ids: list[str]) -> list[Evidence]:
    unknown_ids = set(home_ids) - HOME_LABELS.keys()
    if unknown_ids:
        raise ValueError("Only the two built-in demo homes are available")

    commute_minutes = {"home-a": 34, "home-b": 42}
    park_minutes = {"home-a": 19, "home-b": 7}
    evidence: list[Evidence] = []

    for home_id in home_ids:
        home_label = "A 东门（演示）" if home_id == "home-a" else "B 南门（演示）"
        origin = _location(f"{home_id}-entrance", home_label)
        workplace = _location("demo-workplace", "共同工作地点（演示）")
        park = _location("demo-park-gate", "南岸公园入口（演示）")

        evidence.extend(
            [
                Evidence(
                    id=f"{home_id}-commute",
                    home_id=home_id,
                    category=Category.COMMUTE,
                    origin=origin,
                    destination=workplace,
                    mode="transit",
                    duration_sec=commute_minutes[home_id] * 60,
                    route_steps=[
                        f"{home_label}出发，前往演示公交站",
                        "乘坐合成演示线路，抵达共同工作地点",
                    ],
                ),
                Evidence(
                    id=f"{home_id}-park",
                    home_id=home_id,
                    category=Category.PARK,
                    origin=origin,
                    destination=park,
                    mode="walking",
                    duration_sec=park_minutes[home_id] * 60,
                    route_steps=(
                        [
                            "从 A 东门沿生活路向南步行",
                            "绕行一段弯行路后，从公园南门进入",
                        ]
                        if home_id == "home-a"
                        else [
                            "从 B 南门沿林荫步道步行",
                            "到达南岸公园入口",
                        ]
                    ),
                ),
            ]
        )

    return evidence
