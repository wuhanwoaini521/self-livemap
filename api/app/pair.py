from fastapi import APIRouter
from pydantic import Field

from app.schemas import ApiModel

router = APIRouter()


class Times(ApiModel):
    first: int | None = Field(ge=0)
    second: int | None = Field(ge=0)


class PairRequest(ApiModel):
    minutes: int = Field(ge=1, le=120)
    candidates: list[Times] = Field(min_length=1, max_length=20)


@router.post("/api/v1/pair")
def rank_pair(request: PairRequest):
    """Input contains only candidates eligible under the first person's rules."""
    ranked = []
    for index, row in enumerate(request.candidates):
        if row.second is not None and row.second > request.minutes * 60:
            status = "over"
        elif row.first is None or row.second is None:
            status = "unknown"
        else:
            status = "pass"
        ranked.append({"index": index, "status": status})
    def order(item):
        row = request.candidates[item["index"]]
        if item["status"] != "pass":
            return (1 if item["status"] == "unknown" else 2,)
        return (0, max(row.first, row.second), row.first + row.second)
    return sorted(ranked, key=order)

\n